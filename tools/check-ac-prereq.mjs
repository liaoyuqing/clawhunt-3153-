#!/usr/bin/env node
// Prerequisite probe for the two acceptance criteria that need a real cloud account.
//
// AC1 (docker compose runs on a dev node, root and password SSH are refused) and AC3
// (the instance role can read the media bucket and is refused on every other bucket)
// cannot be produced without an Alibaba Cloud account, a running ECS instance and a
// real STS credential. This machine has none of them, and fabricating a screenshot or a
// console paste is not acceptable, so this script reports exactly which prerequisite is
// absent. Every row prints four fixed fields: 前置条件 | 期望 | 实测 | 结论.
// The conclusion is either ok or missing; the exit code is 0 only when every row is ok.
//
// Usage: node tools/check-ac-prereq.mjs [--log docs/checks/ac-prereq.log]
// Exit code: 0 all prerequisites met, 1 something is missing.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const terraform = process.env.TERRAFORM_BIN || "terraform";

function command(cmd, args) {
  try {
    const result = spawnSync(cmd, args, { encoding: "utf8", timeout: 60000 });
    if (result.error) return { ok: false, detail: String(result.error.code || result.error.message) };
    return { ok: result.status === 0, detail: ((result.stdout || "") + (result.stderr || "")).trim(), code: result.status };
  } catch (error) {
    return { ok: false, detail: String(error) };
  }
}

const rows = [];
function row(name, expected, probe) {
  const result = probe();
  rows.push({ name, expected, actual: result.detail || (result.ok ? "present" : "absent"), ok: Boolean(result.ok) });
}

row("Node.js 运行时版本", ">= 20", () => ({
  ok: Number(process.versions.node.split(".")[0]) >= 20,
  detail: process.version,
}));

row("terraform 可执行且版本", ">= 1.6.0", () => {
  const result = command(terraform, ["version"]);
  if (!result.ok) return { ok: false, detail: "not found（安装 terraform 或设置 TERRAFORM_BIN）" };
  const match = result.detail.match(/Terraform v([0-9.]+)/);
  const version = match ? match[1] : "unknown";
  return { ok: Boolean(match) && Number(version.split(".")[1]) >= 6, detail: version };
});

row("Python 3 + PyYAML（渲染结果 YAML 校验）", "import yaml 成功", () => {
  const result = command(process.env.PYTHON_BIN || "python", ["-c", "import yaml,sys;sys.stdout.write(yaml.__version__)"]);
  return { ok: result.ok, detail: result.ok ? "PyYAML " + result.detail : "missing" };
});

row("阿里云账号凭证（ALICLOUD_ACCESS_KEY / ALICLOUD_SECRET_KEY）", "变量已设置且 sts:GetCallerIdentity 返回账号", () => {
  if (!process.env.ALICLOUD_ACCESS_KEY || !process.env.ALICLOUD_SECRET_KEY) {
    return { ok: false, detail: "missing（环境变量未设置，本机无云账号）" };
  }
  const result = command("aliyun", ["sts", "GetCallerIdentity"]);
  return { ok: result.ok, detail: result.ok ? "credential accepted" : "aliyun CLI 不可用或凭证被拒绝" };
});

row("aliyun CLI", "aliyun version 有输出", () => {
  const result = command("aliyun", ["version"]);
  return { ok: result.ok, detail: result.ok ? result.detail.split("\n")[0] : "missing" };
});

row("dev 环境已 apply 的真实 ECS 节点（应用节点 2 台 + 运维节点 1 台）", "terraform output 返回 3 个私网地址", () => {
  const stateFile = path.join(root, "envs", "dev", "terraform.tfstate");
  if (!fs.existsSync(stateFile)) return { ok: false, detail: "missing（无 state，节点从未在云上创建）" };
  const result = command(terraform, ["output", "-json", "node_private_ips"]);
  return { ok: result.ok, detail: result.ok ? result.detail : "缺少 node_private_ips 输出" };
});

row("节点可达（堡垒机或 VPN 跳板到私网 22 端口）", "ssh 到应用节点成功", () => {
  const target = process.env.DEV_NODE_SSH_TARGET;
  if (!target) return { ok: false, detail: "missing（未提供 DEV_NODE_SSH_TARGET）" };
  const result = command("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", target, "true"]);
  return { ok: result.ok, detail: result.ok ? "reachable" : "unreachable" };
});

row("节点上 cloud-init 已执行完成", "/var/lib/app-node/versions.txt 存在", () => {
  const target = process.env.DEV_NODE_SSH_TARGET;
  if (!target) return { ok: false, detail: "missing（无节点可查）" };
  const result = command("ssh", ["-o", "BatchMode=yes", target, "test -s /var/lib/app-node/versions.txt && echo done"]);
  return { ok: result.ok, detail: result.ok ? "done" : "marker file absent" };
});

row("节点上 docker compose 插件可用（AC1）", "docker compose version 有输出", () => {
  const target = process.env.DEV_NODE_SSH_TARGET;
  if (!target) return { ok: false, detail: "missing（无节点可查）" };
  const result = command("ssh", ["-o", "BatchMode=yes", target, "docker compose version"]);
  return { ok: result.ok && /Docker Compose version v?[0-9]+/.test(result.detail), detail: result.ok ? result.detail.split("\n")[0] : "docker compose 不可用" };
});

row("节点 SSH 拒绝 root 与密码登录（AC1）", "root 登录与密码登录均被拒绝", () => {
  const target = process.env.DEV_NODE_SSH_TARGET;
  if (!target) return { ok: false, detail: "missing（无节点可查）" };
  const asRoot = command("ssh", ["-o", "BatchMode=yes", "-o", "PreferredAuthentications=publickey", "root@" + target, "true"]);
  const withPassword = command("ssh", ["-o", "BatchMode=no", "-o", "PreferredAuthentications=password", "-o", "PubkeyAuthentication=no", "-o", "ConnectTimeout=8", target, "true"]);
  const rootRefused = !asRoot.ok;
  const passwordRefused = !withPassword.ok;
  return { ok: rootRefused && passwordRefused, detail: "root=" + (rootRefused ? "refused" : "ACCEPTED") + " password=" + (passwordRefused ? "refused" : "ACCEPTED") };
});

row("OSS media 桶存在", "bucket 可列出", () => {
  const result = command("aliyun", ["oss", "ls", "--bucket", process.env.MEDIA_BUCKET || "space-dev-media"]);
  return { ok: result.ok, detail: result.ok ? "exists" : "missing" };
});

row("OSS 反例桶存在（用于验证被拒绝）", "bucket 存在但不是 media", () => {
  const result = command("aliyun", ["oss", "ls", "--bucket", process.env.OTHER_BUCKET || "space-dev-archive"]);
  return { ok: result.ok, detail: result.ok ? "exists" : "missing" };
});

row("节点上可读取实例角色 STS 临时凭证（AC3）", "元数据返回 AccessKeyId / SecurityToken", () => {
  const target = process.env.DEV_NODE_SSH_TARGET;
  const metaUrl = process.env.ECS_METADATA_URL;
  const role = process.env.INSTANCE_ROLE_NAME || "app-node-role";
  if (!target) return { ok: false, detail: "missing（无节点可查）" };
  if (!metaUrl) return { ok: false, detail: "missing（未提供 ECS_METADATA_URL，见 docs/ac-validation-guide.md）" };
  const script =
    "TOKEN=$(curl -s -X PUT -H 'X-aliyun-ecs-metadata-token-ttl-seconds: 60' " + metaUrl + "/latest/api/token) && " +
    "curl -s -H \"X-aliyun-ecs-metadata-token: $TOKEN\" " + metaUrl + "/latest/meta-data/ram/security-credentials/" + role;
  const result = command("ssh", ["-o", "BatchMode=yes", target, script]);
  return { ok: result.ok && /AccessKeyId/.test(result.detail), detail: result.ok ? "credential present" : "no credential" };
});

const missing = rows.filter((entry) => !entry.ok);
const lines = [];
for (const entry of rows) {
  lines.push([entry.name, entry.expected, entry.actual, entry.ok ? "ok" : "missing"].join("|"));
}
lines.push("");
lines.push("前置条件合计=" + rows.length + " ok=" + (rows.length - missing.length) + " missing=" + missing.length);
lines.push("exit_code=" + (missing.length === 0 ? 0 : 1));
const report = lines.join("\n") + "\n";

process.stdout.write(report);

const logIndex = process.argv.indexOf("--log");
if (logIndex !== -1 && process.argv[logIndex + 1]) {
  const logPath = path.resolve(process.cwd(), process.argv[logIndex + 1]);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, report);
}

process.exit(missing.length === 0 ? 0 : 1);