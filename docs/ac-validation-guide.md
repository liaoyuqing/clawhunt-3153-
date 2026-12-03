# AC1 / AC3 真机补录手册

## 当前状态

本次交付在没有阿里云账号的机器上完成：没有 AK/SK，无法创建 ECS 实例，因此

- AC1 缺少真机输出：`docker compose version` 的执行结果、root 与密码登录被拒的终端记录；
- AC3 缺少真机输出：节点上用实例角色 STS 临时凭证访问 media 桶成功、访问其他桶被拒的结果。

本仓库没有、也不会用模拟输出或截图填充这两项。`docs/checks/ac-prereq.log` 把相关前置条件标为 `missing`，本文给出有云账号后逐条补录的命令、预期输出与证据要点。补齐后重跑 `node tools/check-ac-prereq.mjs` 应当全部为 `ok` 并退出 0。

## 0. 补录前准备

```bash
export ALICLOUD_ACCESS_KEY=...        # 具备 ECS/VPC/KMS/OSS/RAM 权限的账号
export ALICLOUD_SECRET_KEY=...
export REGION=cn-shanghai
export SG_ID=$(terraform -chdir=envs/dev output -raw security_group_id)
export ECS_METADATA_URL=...            # ECS 实例元数据服务地址，按云厂商文档填写
export DEV_NODE_SSH_TARGET=deploy@...  # 经堡垒机或 VPN 映射到节点 22 端口的地址
export INSTANCE_ROLE_NAME=app-node-role
```

### 步骤 1：创建 dev 环境

```bash
cd envs/dev
cp terraform.tfvars.example terraform.tfvars   # 填入真实 image_id 与 account_id
terraform init && terraform apply
terraform output -json node_private_ips
```

预期：`node_private_ips` 返回 3 个私网地址，`public_ips` 为 3 个 `null`。把 apply 输出保存为 `docs/checks/apply-dev.log`，末行写入 `[exit code: 0]`。

## 1. AC2：节点无公网 IP

```bash
terraform -chdir=envs/dev plan -no-color | grep -E "internet_max_bandwidth_out|public_ip|eip" 
terraform -chdir=envs/dev show -json $(terraform -chdir=envs/dev plan -out=tfplan -no-color >/dev/null; echo tfplan) | jq ".planned_values.outputs.public_ips"
```

预期：每条实例的 `internet_max_bandwidth_out = 0`，`public_ips.value` 为 `[null, null, null]`，没有任何 EIP 资源。控制台截图要点：实例详情页「公网 IP」一栏为空、带宽峰值为 0。证据存 `docs/checks/ac2-no-public-ip.log`。

## 2. AC1：docker compose 可用、root 与密码登录被拒

在节点上（或经跳板机）：

```bash
ssh -i <私钥> "$DEV_NODE_SSH_TARGET" "docker compose version; echo exit=$?"
```

预期输出形如 `Docker Compose version v2.29.0`，退出码 0。

```bash
ssh -o BatchMode=yes -o PreferredAuthentications=publickey root@"${DEV_NODE_SSH_TARGET#*@}" true; echo "root_ssh_exit=$?"
ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password "$DEV_NODE_SSH_TARGET" true; echo "password_ssh_exit=$?"
```

预期：两次都以 `Permission denied (publickey)` 结束，退出码均为 255。

再补一条配置层佐证（同一台节点）：

```bash
sudo sshd -T | grep -iE "^(permitrootlogin|passwordauthentication|allowusers|port)"
```

预期：`permitrootlogin no`、`passwordauthentication no`、`allowusers deploy`、`port 22`。

证据要点（截图或文本日志）：

1. 终端提示符带主机名，命令与输出连续可见；
2. 第一条命令的 `Docker Compose version` 版本行完整；
3. 两条 ssh 命令的 `Permission denied` 与 `echo` 出来的退出码；
4. `sshd -T` 的四个字段。

文本证据分别存 `docs/checks/ac1-docker-compose.log` 与 `docs/checks/ac1-ssh-denied.log`，每个文件末尾追加 `[exit code: N]`。

## 3. AC3：实例角色 STS 只能访问 media 桶

在节点上取临时凭证：

```bash
ROLE=app-node-role
TOKEN=$(curl -s -X PUT -H "X-aliyun-ecs-metadata-token-ttl-seconds: 60" "$ECS_METADATA_URL/latest/api/token")
CRED=$(curl -s -H "X-aliyun-ecs-metadata-token: $TOKEN" "$ECS_METADATA_URL/latest/meta-data/ram/security-credentials/$ROLE")
export ALIBABA_CLOUD_ACCESS_KEY_ID=$(echo "$CRED" | jq -r .AccessKeyId)
export ALIBABA_CLOUD_ACCESS_KEY_SECRET=$(echo "$CRED" | jq -r .AccessKeySecret)
export ALIBABA_CLOUD_SECURITY_TOKEN=$(echo "$CRED" | jq -r .SecurityToken)
```

预期：`$CRED` 含 `AccessKeyId`、`AccessKeySecret`、`SecurityToken`、`Expiration`，不打印完整密钥（只打印长度或前缀）。

```bash
aliyun oss ls oss://space-dev-media; echo "media_exit=$?"
aliyun oss ls oss://space-dev-archive; echo "other_exit=$?"
```

预期：第一条成功（退出码 0，列出对象或空列表），第二条返回 `AccessDenied` / `NoPermission`（退出码非 0）。证据存 `docs/checks/ac3-sts-oss.log`，末行 `[exit code: N]`。

## 4. AC4：换镜像版本先建新实例再销毁旧实例

```bash
cd tests/plan-semantics
terraform plan -no-color -var image_id=ubuntu_24_04_x64_20G_alibase_20250915.vhd -out=plan-a.tfplan
# 用 plan-a 作为前置 state（仓库内 tools/plan-evidence.mjs 已自动完成这一步）
terraform plan -no-color -var image_id=ubuntu_24_04_x64_20G_alibase_20251201.vhd | tee ../ac4-replace.log
```

预期：三台实例出现 `# module.compute.alicloud_instance.app[0] will be replaced due to changes in replace_triggered_by`，并带 `+/- create replacement and then destroy`，汇总行为 `Plan: 15 to add, 0 to change, 4 to destroy.`。在真实环境里同样可以先 `terraform plan` 观察到该顺序再 `apply`。

## 5. 证据规范

- 每份证据必须包含：命令原文、完整输出、退出码、执行时间；
- 截图必须包含主机名与时间，不接受只截取结果行的图片；
- 不修改、不拼接、不模拟任何输出；凭证类输出只保留前缀与长度；
- 补齐后执行 `node tools/check-ac-prereq.mjs`，13 行全部 `ok`、退出码 0，再把 `node tools/run-checks.mjs` 的结果一并提交。
