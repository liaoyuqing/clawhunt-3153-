# 系统加固检查清单

一条一节：编号、检查项、期望结果、检测命令、对应实现位置。命令默认在节点上执行；`$ECS_METADATA_URL` 为 ECS 实例元数据服务地址（由云厂商文档给出，按 `docs/ac-validation-guide.md` 设置，仓库内不写死地址）。

## H01 禁止 root 通过 SSH 登录

- 期望：`permitrootlogin no`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo sshd -T | grep -i "^permitrootlogin"
```

- 对应实现：`/etc/ssh/sshd_config.d/00-app-node-hardening.conf`（cloud-init write_files 第 1 项）

## H02 禁止密码方式 SSH 登录

- 期望：`passwordauthentication no`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo sshd -T | grep -i "^passwordauthentication"
```

- 对应实现：同上

## H03 禁止键盘交互与空密码

- 期望：`kbdinteractiveauthentication no`、`permitemptypasswords no`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo sshd -T | grep -iE "^(kbdinteractiveauthentication|permitemptypasswords)"
```

- 对应实现：同上

## H04 只允许 deploy 用户登录

- 期望：`allowusers deploy`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo sshd -T | grep -i "^allowusers"
```

- 对应实现：同上

## H05 deploy 用户仅密钥登录

- 期望：`passwd -S` 输出第二个字段为 `L`（锁定），`authorized_keys` 权限 600
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
passwd -S deploy; ls -l ~/.ssh/authorized_keys
```

- 对应实现：cloud-init users 段：`lock_passwd: true`、`passwd: "!"`

## H06 SSH 只监听 22 端口

- 期望：`port 22`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo sshd -T | grep -i "^port"
```

- 对应实现：sshd 加固片段 `Port 22`

## H07 全局禁止密码认证兜底

- 期望：`ssh_pwauth: false`、`disable_root: true`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
grep -E "^(ssh_pwauth|disable_root)" /var/lib/cloud/instance/cloud-config.txt 2>/dev/null || grep -E "^(ssh_pwauth|disable_root)" /var/log/cloud-init-output.log
```

- 对应实现：cloud-init 顶层 `ssh_pwauth: false`、`disable_root: true`

## H08 SSH 认证强度与转发限制

- 期望：`maxauthtries 3`、`x11forwarding no`、`allowtcpforwarding no`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo sshd -T | grep -iE "^(maxauthtries|x11forwarding|allowtcpforwarding)"
```

- 对应实现：sshd 加固片段

## H09 防火墙默认丢弃

- 期望：`policy drop` 出现在 input 与 forward 链
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo nft list ruleset | grep -E "policy (drop|accept)"
```

- 对应实现：`/etc/nftables.conf`（cloud-init write_files 第 5 项）

## H10 只放行 22 与 8000

- 期望：`tcp dport { 22, 8000 } accept` 且无其他 accept 入站
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo nft list ruleset | grep "dport"
```

- 对应实现：同上，端口来自 `app_ports = [22, var.app_port]`

## H11 系统时区与时间同步

- 期望：`Asia/Shanghai`，chrony 状态 `Leap status : Normal`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
timedatectl | grep "Time zone"; chronyc tracking | grep -i "Leap status"
```

- 对应实现：cloud-init `timezone` 与 chrony 配置

## H12 chrony 启用且替换 systemd-timesyncd

- 期望：`systemctl is-enabled chrony` 为 `enabled`，timesyncd 为 `disabled` 或 `not-found`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
systemctl is-enabled chrony; systemctl is-enabled systemd-timesyncd
```

- 对应实现：cloud-init runcmd：安装 chrony、停用 timesyncd、`chronyc makestep`

## H13 journald 磁盘上限

- 期望：`SystemMaxUse=2G`、`RuntimeMaxUse=256M`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
grep -E "^(SystemMaxUse|RuntimeMaxUse)" /etc/systemd/journald.conf.d/50-app-node.conf; journalctl --disk-usage
```

- 对应实现：`/etc/systemd/journald.conf.d/50-app-node.conf`

## H14 Docker Engine 已安装并运行

- 期望：`systemctl is-active docker` 为 `active`，`docker --version` 有输出
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
systemctl is-active docker; docker --version
```

- 对应实现：cloud-init runcmd：从内网镜像安装 docker-ce、containerd、buildx

## H15 Docker compose 插件可用

- 期望：`Docker Compose version v2.29.0` 或更高
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
docker compose version
```

- 对应实现：cloud-init runcmd 安装 `docker-compose-plugin` 并做版本下限校验

## H16 Docker 日志驱动与轮转参数

- 期望：`log-driver` 为 `json-file`，`max-size` 为 `50m`，`max-file` 为 `5`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
docker info --format "{{.LoggingDriver}}"; cat /etc/docker/daemon.json
```

- 对应实现：`/etc/docker/daemon.json`

## H17 Docker 守护进程收紧

- 期望：`live-restore: true`、`no-new-privileges: true`、`userland-proxy: false`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
sudo jq ". + {}" /etc/docker/daemon.json
```

- 对应实现：`/etc/docker/daemon.json`

## H18 节点无公网地址

- 期望：`ip -4 addr` 只有私网地址；元数据 `public-ipv4` 为空
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
ip -4 addr show | grep inet; curl -s "$ECS_METADATA_URL/latest/meta-data/public-ipv4"
```

- 对应实现：实例参数 `internet_max_bandwidth_out = 0`，模块内无 EIP 资源

## H19 元数据服务强制 IMDSv2

- 期望：未带 token 的请求返回 403/401，带 token 返回 200
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
curl -s -o /dev/null -w "%{http_code}" "$ECS_METADATA_URL/latest/meta-data/instance-id"
```

- 对应实现：实例参数 `http_tokens = "required"`、`http_put_response_hop_limit = 1`

## H20 实例角色已挂载且可读最小权限凭证

- 期望：`security-credentials` 返回角色名，凭证含 `AccessKeyId`、`SecurityToken`
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
curl -s "$ECS_METADATA_URL/latest/meta-data/ram/security-credentials/app-node-role"
```

- 对应实现：`alicloud_ecs_ram_role_attachment` 与 `ram.tf` 的最小权限策略

## H21 安全组只放行 22 与 8000

- 期望：入方向规则只有 22/22 与 8000/8000，来源为内网网段
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
aliyun ecs DescribeSecurityGroupAttribute --RegionId "$REGION" --SecurityGroupId "$SG_ID"
```

- 对应实现：`modules/compute/security-group.tf`

## H22 cloud-init 执行完成

- 期望：`/var/lib/app-node/versions.txt` 存在且非空
- 检测命令（在节点上以 deploy 用户执行，需要提权的加 `sudo`）：

```bash
cat /var/lib/app-node/versions.txt
```

- 对应实现：cloud-init runcmd 最后写入该文件


## 复核方式

`docs/checks/static-audit.log` 覆盖配置层（H01、H02、H04、H09、H10、H13、H16、H18、H19、H20 的模板与资源定义），`docs/checks/cloud-init-render.log` 覆盖渲染层（H01、H02、H04、H06、H10、H13、H16）。H14、H15、H18 的运行时结果需要在真实节点上执行本清单命令，见 `docs/ac-validation-guide.md`。
