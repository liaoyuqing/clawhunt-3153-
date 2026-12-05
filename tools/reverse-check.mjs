#!/usr/bin/env node
// Reverse control for the checkers.
//
// A check that never fails proves nothing. This script copies the repository three
// times, breaks exactly one property per copy (public address, password login,
// unencrypted disks) plus copies that break the cloud-init document and put the shell
// command substitution back to a doubled dollar, and asserts that the corresponding
// checker turns red and names the broken check.
// The pristine copy must stay green, otherwise the mutations prove nothing.
//
// Exit code: 0 when the baseline is green and every mutation is caught, 1 otherwise.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checksDir = path.join(root, "docs", "checks");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reverse-check-"));

function copyRepo(target) {
  fs.cpSync(root, target, {
    recursive: true,
    filter: (source) => {
      const relative = path.relative(root, source).replace(/\\/g, "/");
      if (relative.startsWith(".git/") || relative === ".git") return false;
      if (relative.startsWith(".terraform/")) return false;
      if (relative.includes(".terraform/")) return false;
      if (relative.endsWith(".tfstate") || relative.endsWith(".tfstate.backup")) return false;
      if (relative.startsWith("tests/plan-semantics/.terraform")) return false;
      return true;
    },
  });
}

function runNode(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return { code: result.status, output: (result.stdout || "") + (result.stderr || "") };
}

function failingIds(output) {
  return output
    .split("\n")
    .filter((line) => line.startsWith("FAIL |"))
    .map((line) => line.split("|")[2].trim());
}

const scenarios = [
  {
    id: "rc-public-ip",
    name: "开放公网 IP：实例带宽改为 100Mbps",
    checker: "audit",
    expects: ["internet-bandwidth-out-zero"],
    mutate: (dir) => {
      const file = path.join(dir, "modules/compute/main.tf");
      const before = fs.readFileSync(file, "utf8");
      const after = before.replace(/internet_max_bandwidth_out = 0/g, "internet_max_bandwidth_out = 100");
      fs.writeFileSync(file, after);
      return after !== before;
    },
  },
  {
    id: "rc-password-login",
    name: "放开密码登录：PermitRootLogin yes / PasswordAuthentication yes / ssh_pwauth true",
    checker: "audit",
    expects: ["sshd-root-login-disabled", "sshd-password-auth-disabled", "ssh-pwauth-global"],
    mutate: (dir) => {
      const file = path.join(dir, "modules/compute/templates/cloud-init.yaml.tftpl");
      const before = fs.readFileSync(file, "utf8");
      const after = before
        .replace(/PermitRootLogin no/g, "PermitRootLogin yes")
        .replace(/PasswordAuthentication no/g, "PasswordAuthentication yes")
        .replace(/^ssh_pwauth: false/m, "ssh_pwauth: true");
      fs.writeFileSync(file, after);
      return after !== before;
    },
  },
  {
    id: "rc-no-encryption",
    name: "去掉加密：系统盘与数据盘 encrypted = false",
    checker: "audit",
    expects: ["system-disk-encrypted", "data-disk-encrypted"],
    mutate: (dir) => {
      const file = path.join(dir, "modules/compute/main.tf");
      const before = fs.readFileSync(file, "utf8");
      const after = before
        .replace(/system_disk_encrypted(\s+)= true/g, "system_disk_encrypted$1= false")
        .replace(/(\n\s+)encrypted(\s+)= true/g, "$1encrypted$2= false");
      fs.writeFileSync(file, after);
      return after !== before;
    },
  },
  {
    id: "rc-rendered-password-login",
    name: "渲染结果被改：镜像里的 sshd 允许密码登录",
    checker: "render",
    expects: ["rendered-password-auth"],
    mutate: (dir) => {
      const file = path.join(dir, "docs/checks/cloud-init-rendered.yaml");
      if (!fs.existsSync(file)) return false;
      const before = fs.readFileSync(file, "utf8");
      const after = before.replace(/PasswordAuthentication no/g, "PasswordAuthentication yes");
      fs.writeFileSync(file, after);
      return after !== before;
    },
  },
  {
    id: "rc-cloud-init-dollar-escape",
    name: "回归：把 shell 命令替换写回双美元符号（Terraform 只还原双美元加花括号）",
    checker: "audit",
    expects: ["template-dollar-escape"],
    mutate: (dir) => {
      const file = path.join(dir, "modules/compute/templates/cloud-init.yaml.tftpl");
      const before = fs.readFileSync(file, "utf8");
      // A function replacer keeps the doubled dollar literal: in a replacement string
      // "$$" means a single "$", which would make the mutation a no-op.
      const after = before.replace('installed="$(docker compose version --short)"', () => 'installed="$$(docker compose version --short)"');
      fs.writeFileSync(file, after);
      return after !== before;
    },
  },
  {
    id: "rc-runcmd-syntax",
    name: "渲染后的 runcmd 有语法错误： compose 版本判断少了右方括号",
    checker: "render",
    expects: ["runcmd-shell-syntax"],
    mutate: (dir) => {
      const file = path.join(dir, "docs/checks/cloud-init-rendered.yaml");
      if (!fs.existsSync(file)) return false;
      const before = fs.readFileSync(file, "utf8");
      const after = before.replace('if [ -z "$installed" ]; then', 'if [ -z "$installed" then');
      fs.writeFileSync(file, after);
      return after !== before;
    },
  },
];

const rows = [];

// Baseline: the untouched copy has to pass.
const baselineDir = path.join(tempRoot, "baseline");
copyRepo(baselineDir);
const baseline = runNode([path.join("tools", "static-audit.mjs")], baselineDir);
rows.push({
  scenario: "baseline（未改动的副本）",
  mutation: "无",
  expected: "static-audit 退出码 0",
  actual: "退出码 " + baseline.code,
  failed: failingIds(baseline.output),
  verdictExpected: "green",
  verdictActual: baseline.code === 0 ? "green" : "red",
  ok: baseline.code === 0,
});

for (const scenario of scenarios) {
  const dir = path.join(tempRoot, scenario.id);
  copyRepo(dir);
  const mutated = scenario.mutate(dir);
  const result = scenario.checker === "audit"
    ? runNode([path.join("tools", "static-audit.mjs")], dir)
    : runNode([path.join("tools", "render-cloud-init.mjs"), path.join("docs/checks/cloud-init-rendered.yaml")], dir);
  const failed = failingIds(result.output);
  const caught = result.code !== 0 && scenario.expects.every((id) => failed.includes(id));
  rows.push({
    scenario: scenario.id + "（" + scenario.name + "）",
    mutation: mutated ? "已改坏" : "未能改坏",
    expected: "退出码非 0 且失败项包含 " + scenario.expects.join(","),
    actual: "退出码 " + result.code + " 失败项 " + (failed.join(",") || "none"),
    failed,
    verdictExpected: "red",
    verdictActual: result.code === 0 ? "green" : "red",
    ok: mutated && caught,
  });
}

fs.rmSync(tempRoot, { recursive: true, force: true });

for (const row of rows) {
  console.log([row.ok ? "PASS" : "FAIL", row.scenario, "| 变更=" + row.mutation, "| 期望=" + row.expected, "| 实测=" + row.actual].join(" | "));
}
console.log("");
const bad = rows.filter((row) => !row.ok);
console.log("scenarios=" + rows.length + " passed=" + (rows.length - bad.length) + " failed=" + bad.length);

fs.mkdirSync(checksDir, { recursive: true });
fs.writeFileSync(path.join(checksDir, "reverse-check.json"), JSON.stringify({ generatedAt: new Date().toISOString(), scenarios: rows }, null, 2) + "\n");

console.log("exit_code=" + (bad.length === 0 ? 0 : 1));
process.exit(bad.length === 0 ? 0 : 1);
