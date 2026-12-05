# 应用计算节点模块：ECS 实例、系统加固与 Docker 运行环境

本仓库交付订单 3153（S2-INFRA-010）的 Terraform 模块与配套校验工具：在应用子网创建应用节点（默认 2 台，分布两个可用区）与 1 台运维节点，均无公网地址，系统盘与数据盘用客户主密钥加密，实例 RAM 角色只授予 media 桶与 KMS 最小权限，cloud-init 完成 Docker 运行环境与系统加固。

所有示例标识（账号、网段、桶名、公钥、镜像名）均为虚构，仓库内不含任何真实凭证或客户数据。

## 1. 目录结构

```text
modules/compute/            Terraform 模块本体
  versions.tf               Terraform 与 provider 版本约束
  variables.tf              模块入参（每项含 description 与 type）
  main.tf                   实例、替换标记、角色挂载
  security-group.tf         sg_app：只放行 22 与 8000
  ram.tf                    实例角色、最小权限策略、挂载关系
  outputs.tf                私网 IP 列表、角色名等输出
  templates/cloud-init.yaml.tftpl   cloud-init 模板（templatefile 渲染）
envs/dev/                   dev 环境调用示例（VPC、子网、KMS、两个 OSS 桶、模块调用）
tests/plan-semantics/       离线 plan 语义夹具（合成标识，永不 apply）
tools/                      校验工具（HCL 读取器、静态断言、离线 plan、反向对照）
docs/checks/                每次检查的真实日志与机读结果
docs/hardening-checklist.md 系统加固检查清单（一条一节）
docs/ac-validation-guide.md AC1 / AC3 真机补录步骤
```

## 2. 依赖版本

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| Terraform | >= 1.6.0（验证用 1.17.3） | 计划与校验，`replace_triggered_by` 需要 1.2+ |
| aliyun/alicloud | ~> 2.4（验证用 2.4.0） | ECS、VPC、KMS、OSS、RAM |
| Node.js | >= 20（验证用 26.13.1） | 校验工具，无第三方依赖 |
| Python 3 + PyYAML | 3.11 + 6.0.4 | 渲染后的 cloud-init 做 YAML 解析校验 |
| git | 任意 | 拉取仓库 |

## 3. 安装与初始化

```bash
git clone <仓库地址> && cd clawhunt-3153-
export ALICLOUD_ACCESS_KEY=...     # 只从环境变量读取，不写入任何文件
export ALICLOUD_SECRET_KEY=...
cd envs/dev
cp terraform.tfvars.example terraform.tfvars   # tfvars 已被 .gitignore 排除
terraform init
terraform plan
```

`provider "alicloud"` 不写 access_key / secret_key，凭证只从 `ALICLOUD_ACCESS_KEY`、`ALICLOUD_SECRET_KEY` 环境变量读取；`.gitignore` 排除 `*.tfvars`、`*.tfstate`、`*.tfplan`、私钥与 `.env`。

离线复跑校验（不需要云账号，也不需要网络）：

```bash
export TERRAFORM_BIN=/path/to/terraform          # 未安装到 PATH 时指定
export TF_PLUGIN_CACHE_DIR=/path/to/plugin-cache # 可选：provider 已缓存的机器上可跳过 registry
node tools/run-checks.mjs
```

## 4. 模块入参（摘要）

| 变量 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `app_node_count` | number | 2 | 应用节点数量，prod 保持 2 台跨两个可用区 |
| `instance_type` | string | 无（必填） | 应用节点规格 |
| `ops_instance_type` | string | null | 运维节点规格，空则与 `instance_type` 相同 |
| `image_id` | string | 无（必填） | 锁定具体镜像版本，校验规则拒绝含 `latest` 的取值 |
| `ssh_public_keys` | list(string) | 无（必填） | 至少一把 ed25519/rsa/ecdsa 公钥 |
| `data_disk_gb` | number | 100 | 数据盘容量 |
| `system_disk_gb` | number | 40 | 系统盘容量 |
| `data_cmk_id` | string | 无（必填） | cmk_data 主密钥 ID，两块盘都用它加密 |
| `account_id` | string | 无（必填） | 15 位账号 ID，用于拼资源 ARN |
| `media_bucket_name` | string | media | 唯一允许访问的桶 |
| `app_port` | number | 8000 | 固定为 8000，校验规则强制等于 8000 |
| `ssh_ingress_cidr` / `app_ingress_cidr` | string | 172.20.0.0/16 | 内网网段，校验规则拒绝前缀长度 0 |
| `egress_allowlist_cidrs` | list(string) | 内网 + 100.64.0.0/10 | 出站白名单，不开放全网段 |
| `docker_log_max_size` / `docker_log_max_file` | string/number | 50m / 5 | Docker 日志轮转参数 |

完整清单见 [modules/compute/variables.tf](modules/compute/variables.tf)，34 个变量全部带 description 与 type。

## 5. 模块输出

`app_private_ips`、`node_private_ips`、`app_instance_ids`、`ops_private_ip`、`instance_role_name`、`instance_role_arn`、`instance_role_policy_name`、`security_group_id`、`image_id_in_use`、`availability_zone_layout`、`public_ips`（恒空列表，供断言使用）。

## 6. 逐条测试命令与预期输出

| 命令 | 预期输出 | 预期退出码 |
| --- | --- | --- |
| `terraform fmt -check -recursive` | 无输出 | 0 |
| `cd envs/dev && terraform validate` | `Success! The configuration is valid.` | 0 |
| `cd tests/plan-semantics && terraform validate` | `Success! The configuration is valid.` | 0 |
| `node tools/static-audit.mjs` | `checks=31 passed=31 failed=0` | 0 |
| `node tools/plan-evidence.mjs` | `checks=9 passed=9 failed=0`（需 terraform，产出真实 plan） | 0 |
| `node tools/render-cloud-init.mjs` | `checks=20 passed=20 failed=0`（需 Python；`bash -n` 语法检查需 bash） | 0 |
| `node tools/reverse-check.mjs` | `scenarios=7 passed=7 failed=0` | 0 |
| `node tools/check-ac-prereq.mjs` | 13 行前置条件表，其中 10 行 `missing` | 1（本机无云账号，属预期） |
| `node tools/run-checks.mjs` | `steps=8 failed=0` 且 `ac-states rows=69 expected_mismatch=0` | 0 |

`run-checks.mjs` 依次执行上述检查，把每一步的完整输出与退出码写进 `docs/checks/<步骤>.log`，并把机读结果汇总成 `docs/checks/ac-states.log`（每行固定 5 列：验收项|状态项|期望值|实测值|证据文件，生成器拒绝写入期望值不等于实测值的行）。

## 7. 验收项与证据

| 验收项 | 判定方式 | 证据 |
| --- | --- | --- |
| AC1 服务加固（渲染层） | 真实 plan 里的 user_data 经 YAML 解析后断言：PermitRootLogin no、PasswordAuthentication no、ssh_pwauth false、deploy 用户仅密钥、compose 插件与版本校验；`runcmd` 每段过 `bash -n`，且渲染结果不得再出现 `$$(`/`$$名字` 形式的双美元命令替换残留 | `docs/checks/cloud-init-render.log`、`docs/checks/cloud-init-rendered.yaml` |
| AC1 真机证据 | **未取得**：本机无阿里云账号，无法创建 dev 节点，因此没有 `docker compose version` 的真机输出与登录拒绝截图 | `docs/checks/ac-prereq.log` 标 `missing`，补录步骤见 `docs/ac-validation-guide.md` |
| AC2 节点无公网 IP | 离线 `terraform plan`（真实 plan 文件）+ 结构断言：无 EIP 资源、无 public_ip/allocate_public_ip、每台实例 `internet_max_bandwidth_out = 0` | `docs/checks/plan-a.log`、`docs/checks/static-audit.log` |
| AC3 实例角色最小权限 | 静态断言：信任策略只允许 `ecs.aliyuncs.com` 代入、策略只覆盖 media 桶与 cmk_data、无通配资源 | `docs/checks/static-audit.log` |
| AC3 真机 STS 证据 | **未取得**：需要真实节点上的实例角色与 STS 临时凭证 | `docs/checks/ac-prereq.log` 标 `missing`，补录步骤见 `docs/ac-validation-guide.md` |
| AC4 换镜像先建后删 | 用 plan A 合成前置 state，改 `image_id` 再 plan：实例动作 `["create","delete"]`、替换原因 `replace_triggered_by`、`Plan: ... 4 to destroy` | `docs/checks/plan-b.log` |

**AC1 与 AC3 未取得真机证据**：本机没有阿里云账号与 AccessKey，无法创建 ECS 实例，也就无法登录节点执行 `docker compose version`、无法从实例元数据取 STS 临时凭证访问 OSS。仓库内不含任何模拟的 console 输出、STS 凭证或终端截图；`docs/checks/ac-prereq.log` 如实把相关前置条件标为 `missing`，`docs/ac-validation-guide.md` 给出有云账号后逐条补录的命令、预期输出与截图要点。

## 8. 回滚与变更语义

- 两台实例资源都设置 `create_before_destroy = true`：先建新节点、加入负载均衡，再摘除并销毁旧节点。
- provider 把 `image_id`、`user_data` 当作可原地更新的属性。模块用 `terraform_data.node_revision` 记录「镜像版本 + 渲染后的 cloud-init 摘要」，实例通过 `replace_triggered_by` 监听它，因此换镜像或改模板在 plan 里表现为 `must be replaced`，而不是在运行中的机器上原地改。
- `user_data` 不在 `ignore_changes` 里，模板变更不会被静默忽略。

## 9. 与其他工单的对接点

| 对接方 | 接口 | 说明 |
| --- | --- | --- |
| 网络工单 | `vpc_id`、`app_vswitch_ids`、`ops_vswitch_id` | 由本模块外部传入，子网须为私有子网 |
| NAT 网关工单 | 出站白名单 `egress_allowlist_cidrs` | 节点无公网地址，出网统一走 NAT |
| 负载均衡工单 | 输出 `app_private_ips` | 后端服务器组按此列表注册，配合先建后删 |
| 存储工单 | `media_bucket_name`、`account_id` | 策略 ARN 按账号与桶名拼接 |
| 密钥工单 | `data_cmk_id` | 系统盘、数据盘、KMS 解密权限都用同一个 cmk_data |
| 监控 / 日志工单 | 运维节点私网地址、`/var/lib/app-node/versions.txt` | 运维节点承载监控与日志转发 |

## 10. 已知限制

1. AC1 / AC3 的真机证据缺失，原因与补录方式见上；本仓库只用离线 plan 与静态断言证明配置层性质。
2. 离线 plan 使用一次性假凭证并带 `-refresh=false`，不访问阿里云 API；它证明的是配置与替换语义，不等于真实资源已创建。
3. 首次 `terraform init` 需要访问 provider registry；离线机器可预置 plugin cache 并设置 `TF_PLUGIN_CACHE_DIR`，`docs/checks/plan-init.log` 记录了本机首次 init 时的网络失败与随后的缓存命中。
4. 模块不创建负载均衡、NAT 网关、日志服务与监控告警，这些属其他工单，通过第 9 节的接口对接。
