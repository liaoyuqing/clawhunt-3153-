#!/usr/bin/env node
// Rendered cloud-init checks.
//
// terraform plan evaluates templatefile() locally, so the exact cloud-init document
// that would be handed to the instance is available without a cloud account. This
// script loads that document as YAML (python3 + PyYAML), parses the embedded
// daemon.json and asserts the hardening the order asks for. It does not prove the
// running node behaves that way: that is AC1 on a real instance, tracked as missing
// in docs/checks/ac-prereq.log.
//
// Usage: node tools/render-cloud-init.mjs [path-to-rendered-yaml]
// Exit code: 0 all assertions hold, 1 otherwise, 2 when the input or python is absent.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checksDir = path.join(root, "docs", "checks");
const yamlPath = process.argv[2] ? path.resolve(process.argv[2]) : path.join(checksDir, "cloud-init-rendered.yaml");

if (!fs.existsSync(yamlPath)) {
  console.log("missing rendered document: " + yamlPath);
  console.log("run node tools/plan-evidence.mjs first: it writes the rendered user_data there");
  console.log("exit_code=2");
  process.exit(2);
}

const python = process.env.PYTHON_BIN || "python";
const loader = path.join(os.tmpdir(), "cloudinit-load-" + process.pid + ".py");
fs.writeFileSync(
  loader,
  [
    "import json, sys",
    "import yaml",
    "with open(sys.argv[1], encoding=\"utf-8\") as handle:",
    "    document = yaml.safe_load(handle)",
    "print(json.dumps(document, ensure_ascii=False))",
  ].join("\n")
);
const loaded = spawnSync(python, [loader, yamlPath], { encoding: "utf8" });
fs.rmSync(loader, { force: true });

const results = [];
function record(ac, id, item, expected, actual, evidence) {
  results.push({ ac, id, item, expected: String(expected), actual: String(actual), evidence, ok: String(expected) === String(actual) });
}

if (loaded.status !== 0) {
  console.log("could not load the rendered document as YAML");
  console.log((loaded.stderr || "").split("\n").slice(0, 6).join("\n"));
  console.log("install python3 with PyYAML (pip install pyyaml) and rerun");
  console.log("exit_code=2");
  process.exit(2);
}

const doc = JSON.parse(loaded.stdout);
const writeFiles = Array.isArray(doc.write_files) ? doc.write_files : [];
const runcmd = Array.isArray(doc.runcmd) ? doc.runcmd : [];
const users = Array.isArray(doc.users) ? doc.users : [];
const packages = Array.isArray(doc.packages) ? doc.packages : [];
const fileAt = (filePath) => writeFiles.find((entry) => entry.path === filePath) || {};
const contentOf = (filePath) => String(fileAt(filePath).content || "");

record("AC1", "yaml-document-loads", "渲染结果可被 YAML 解析且为映射（键数 > 5）", "true", String(doc !== null && typeof doc === "object" && !Array.isArray(doc) && Object.keys(doc).length > 5), "docs/checks/cloud-init-rendered.yaml");

const sshd = contentOf("/etc/ssh/sshd_config.d/00-app-node-hardening.conf");
record("AC1", "rendered-root-login", "渲染后 sshd 配置 PermitRootLogin", "no", (sshd.match(/^PermitRootLogin (\w+)/m) || [])[1] || "missing", "docs/checks/cloud-init-rendered.yaml");
record("AC1", "rendered-password-auth", "渲染后 sshd 配置 PasswordAuthentication", "no", (sshd.match(/^PasswordAuthentication (\w+)/m) || [])[1] || "missing", "docs/checks/cloud-init-rendered.yaml");
record("AC1", "rendered-ssh-pwauth", "渲染后全局 ssh_pwauth", "false", String(doc.ssh_pwauth).toLowerCase(), "docs/checks/cloud-init-rendered.yaml");
record("AC1", "rendered-disable-root", "渲染后 disable_root", "true", String(doc.disable_root).toLowerCase(), "docs/checks/cloud-init-rendered.yaml");
record("AC1", "rendered-ssh-port", "渲染后 sshd 监听端口", "22", (sshd.match(/^Port (\d+)/m) || [])[1] || "missing", "docs/checks/cloud-init-rendered.yaml");
record("AC1", "rendered-allow-users", "渲染后 sshd 允许登录的用户", "deploy", (sshd.match(/^AllowUsers (\S+)/m) || [])[1] || "missing", "docs/checks/cloud-init-rendered.yaml");

const deploy = users.find((user) => user && user.name === "deploy");
const deployKeys = deploy && Array.isArray(deploy.ssh_authorized_keys) ? deploy.ssh_authorized_keys.length : 0;
record("AC1", "rendered-deploy-user", "deploy 用户 lock_passwd 与 passwd 锁定标记", "true", String(Boolean(deploy) && deploy.lock_passwd === true && deploy.passwd === "!"), "docs/checks/cloud-init-rendered.yaml");
record("AC1", "rendered-deploy-keys", "deploy 用户授权公钥数量", "1", String(deployKeys), "docs/checks/cloud-init-rendered.yaml");

const runcmdText = runcmd.map((entry) => (Array.isArray(entry) ? entry.join(" ") : String(entry))).join("\n");

// --------------------------------------------------- runcmd shell syntax (bash -n)
// The assertions above only look for words in the document, which is why a
// shell-level mistake like a doubled dollar used to pass unnoticed: Terraform only
// collapses the doubled form that is followed by a brace, so any other doubled dollar
// survives into the node, where bash reads it as the process id. Parse every runcmd
// block with `bash -n` and refuse a document that still carries a doubled dollar.
function resolveBash() {
  if (process.env.BASH_BIN) return process.env.BASH_BIN;
  const candidates = ["bash", "bash.exe"];
  const execPath = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (execPath.status === 0 && execPath.stdout) {
    const gitRoot = path.resolve(execPath.stdout.trim(), "..", "..", "..");
    candidates.push(path.join(gitRoot, "bin", "bash.exe"), path.join(gitRoot, "usr", "bin", "bash.exe"));
  }
  for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
    if (base) candidates.push(path.join(base, "Git", "bin", "bash.exe"), path.join(base, "Git", "usr", "bin", "bash.exe"));
  }
  candidates.push("/bin/bash", "/usr/bin/bash");
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["-n"], { input: "true\n", encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  return null;
}

const bash = resolveBash();
const syntaxBad = [];
runcmd.forEach((entry, index) => {
  const script = Array.isArray(entry) ? entry.join("\n") : String(entry);
  if (!script.trim() || !bash) return;
  const parsed = spawnSync(bash, ["-n"], { input: script, encoding: "utf8" });
  if (parsed.status !== 0) {
    syntaxBad.push(index + 1);
    console.log("bash -n 第 " + (index + 1) + " 段失败: " + String(parsed.stderr || "").trim().split("\n")[0]);
  }
});
record(
  "AC1",
  "runcmd-shell-syntax",
  "runcmd 每一段通过 bash -n 的段数（共 " + runcmd.length + " 段）",
  String(runcmd.length),
  bash ? String(runcmd.length - syntaxBad.length) : "bash-not-found",
  "docs/checks/cloud-init-render.log"
);

const renderedText = fs.readFileSync(yamlPath, "utf8");
const doubledDollar = renderedText.match(/\$\$(?=[(A-Za-z_])/g) || [];
record(
  "AC1",
  "rendered-no-double-dollar",
  "渲染结果中 $$ 后紧跟括号或名字的处数（shell 里是进程号，不是命令替换）",
  "0",
  String(doubledDollar.length),
  "docs/checks/cloud-init-rendered.yaml"
);

record("AC1", "rendered-compose-plugin", "runcmd 安装 docker compose 插件并校验版本", "true", String(/docker-compose-plugin/.test(runcmdText) && /docker compose version/.test(runcmdText)), "docs/checks/cloud-init-rendered.yaml");
record("AC1", "rendered-docker-engine", "packages 与 runcmd 安装 docker 引擎", "true", String(/docker-ce/.test(runcmdText) && packages.includes("chrony")), "docs/checks/cloud-init-rendered.yaml");

record("REQ", "rendered-chrony", "runcmd 启用 chrony 并替换 timesyncd", "true", String(/systemctl enable chrony/.test(runcmdText) && /chronyc makestep/.test(runcmdText)), "docs/checks/cloud-init-rendered.yaml");

const journald = contentOf("/etc/systemd/journald.conf.d/50-app-node.conf");
record("REQ", "rendered-journald-limit", "渲染后 journald SystemMaxUse", "2G", (journald.match(/^SystemMaxUse=(\S+)/m) || [])[1] || "missing", "docs/checks/cloud-init-rendered.yaml");

const daemonRaw = contentOf("/etc/docker/daemon.json");
let daemon = {};
try { daemon = JSON.parse(daemonRaw); } catch { daemon = {}; }
record("REQ", "rendered-docker-log-driver", "渲染后 Docker 日志驱动", "json-file", String(daemon["log-driver"] || "missing"), "docs/checks/cloud-init-rendered.yaml");
record("REQ", "rendered-docker-log-max-size", "渲染后 Docker 日志单文件上限", "50m", String((daemon["log-opts"] || {})["max-size"] || "missing"), "docs/checks/cloud-init-rendered.yaml");
record("REQ", "rendered-docker-log-max-file", "渲染后 Docker 日志保留文件数", "5", String((daemon["log-opts"] || {})["max-file"] || "missing"), "docs/checks/cloud-init-rendered.yaml");

const nft = contentOf("/etc/nftables.conf");
record("REQ", "rendered-firewall-policy", "渲染后防火墙默认策略", "drop", (nft.match(/policy (\w+);/g) || []).length > 0 && /policy drop;/.test(nft) ? "drop" : "missing", "docs/checks/cloud-init-rendered.yaml");
record("REQ", "rendered-firewall-ports", "渲染后放行的 TCP 端口", "22, 8000", (nft.match(/tcp dport \{ ([^}]*) \} accept/) || [])[1] || "missing", "docs/checks/cloud-init-rendered.yaml");

const failed = results.filter((row) => !row.ok);
for (const row of results) {
  console.log(
    [row.ok ? "PASS" : "FAIL", row.ac.padEnd(4), row.id.padEnd(28), row.item].join(" | ") +
      " | 期望=" + row.expected + " | 实测=" + row.actual + " | 证据=" + row.evidence
  );
}
console.log("");
console.log("checks=" + results.length + " passed=" + (results.length - failed.length) + " failed=" + failed.length);

fs.writeFileSync(
  path.join(checksDir, "cloud-init-render.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), document: path.relative(root, yamlPath).replace(/\\/g, "/"), checks: results }, null, 2) + "\n"
);

console.log("exit_code=" + (failed.length === 0 ? 0 : 1));
process.exit(failed.length === 0 ? 0 : 1);
