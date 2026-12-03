#!/usr/bin/env node
// Offline plan evidence for AC2 and AC4.
//
// A plan against an empty state builds the change graph without calling the cloud
// API, so it can run with throwaway credential strings. AC4 needs an existing state
// to compare against: this script synthesizes one from the first plan, then plans
// again with a different image version and reads the action ordering from
// "terraform show -json".
//
// Nothing here is a console screenshot: every row is machine readable and is
// derived from the plan file this script itself produced.
//
// Exit code: 0 when every assertion holds, 1 otherwise (2 when terraform is absent).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workdir = path.join(root, "tests", "plan-semantics");
const checksDir = path.join(root, "docs", "checks");
const terraform = process.env.TERRAFORM_BIN || "terraform";
const imageA = "ubuntu_24_04_x64_20G_alibase_20250915.vhd";
const imageB = "ubuntu_24_04_x64_20G_alibase_20251201.vhd";
const imageLatest = "ubuntu_24_04_x64_20G_alibase_latest.vhd";

const env = {
  ...process.env,
  // Throwaway values: a plan with -refresh=false never authenticates.
  ALICLOUD_ACCESS_KEY: "offline-plan-dummy-access-key",
  ALICLOUD_SECRET_KEY: "offline-plan-dummy-secret-key",
  TF_IN_AUTOMATION: "1",
  TF_CLI_ARGS: "",
  TF_PLUGIN_CACHE_DIR: process.env.TF_PLUGIN_CACHE_DIR || path.join(os.tmpdir(), "terraform-plugin-cache"),
};

function run(args) {
  const result = spawnSync(terraform, args, { cwd: workdir, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: result.status, output: (result.stdout || "") + (result.stderr || "") };
}

const results = [];
function record(ac, id, item, expected, actual, evidence, ok) {
  results.push({ ac, id, item, expected: String(expected), actual: String(actual), evidence, ok: ok ?? String(expected) === String(actual) });
}

fs.mkdirSync(checksDir, { recursive: true });

const version = run(["--version"]);
if (version.code !== 0) {
  console.log("terraform-not-available: " + version.output.split("\n")[0]);
  console.log("install terraform >= 1.6.0 or set TERRAFORM_BIN, then rerun node tools/plan-evidence.mjs");
  console.log("exit_code=2");
  process.exit(2);
}
console.log("terraform: " + version.output.split("\n")[0].trim());

const init = run(["init", "-input=false", "-no-color"]);
fs.writeFileSync(path.join(checksDir, "plan-init.log"), "$ terraform init -input=false -no-color\n" + init.output + "\n[exit code: " + init.code + "]\n");
if (init.code !== 0) {
  console.log("terraform init failed, see docs/checks/plan-init.log");
  console.log("exit_code=" + init.code);
  process.exit(init.code || 1);
}

function plan(tag, imageId, extraArgs) {
  const outFile = "plan-" + tag + ".tfplan";
  const args = ["plan", "-input=false", "-no-color", "-refresh=false", "-lock=false", "-out=" + outFile, "-var", "image_id=" + imageId];
  if (extraArgs) args.push(...extraArgs);
  const result = run(args);
  return { ...result, outFile, args };
}

// ------------------------------------------------------------------ first plan
// Always start from an empty state so the first plan is a pure create plan.
for (const file of ["terraform.tfstate", "terraform.tfstate.backup"]) {
  const stale = path.join(workdir, file);
  if (fs.existsSync(stale)) fs.rmSync(stale);
}

const planA = plan("a", imageA);
fs.writeFileSync(
  path.join(checksDir, "plan-a.log"),
  "$ terraform " + planA.args.join(" ") + "\n" + planA.output + "\n[exit code: " + planA.code + "]\n"
);
if (planA.code !== 0) {
  console.log("plan A failed, see docs/checks/plan-a.log");
  console.log("exit_code=" + planA.code);
  process.exit(planA.code || 1);
}

const showA = run(["show", "-json", planA.outFile]);
if (showA.code !== 0) {
  console.log("terraform show failed");
  console.log("exit_code=" + showA.code);
  process.exit(showA.code || 1);
}
const planJson = JSON.parse(showA.output);
const changes = planJson.resource_changes || [];
const instances = changes.filter((change) => change.type === "alicloud_instance");

// ------------------------------------------------------------------ AC2: private only
const eipChanges = changes.filter((change) => /eip/i.test(change.type || ""));
record("AC2", "plan-no-eip-resource", "plan 中弹性公网 IP 资源数量", "0", String(eipChanges.length), "docs/checks/plan-a.log");

const publicIpConfigured = instances.filter((change) => {
  const after = change.change.after || {};
  return after.allocate_public_ip === true;
});
record("AC2", "plan-no-public-ip-config", "plan 中显式申请公网地址的实例数", "0", String(publicIpConfigured.length), "docs/checks/plan-a.log");

const bandwidths = instances.map((change) => (change.change.after || {}).internet_max_bandwidth_out);
const bandwidthZero = bandwidths.length > 0 && bandwidths.every((value) => value === 0);
record(
  "AC2",
  "plan-bandwidth-out-zero",
  "plan 中每台实例 internet_max_bandwidth_out（逗号分隔）",
  instances.map(() => "0").join(","),
  bandwidths.join(","),
  "docs/checks/plan-a.log"
);

// ------------------------------------------------- rendered cloud-init (AC1 config)
const appInstance = instances.find((change) => /alicloud_instance\.app\[0\]/.test(change.address));
const userData = (appInstance?.change.after || {}).user_data || "";
fs.writeFileSync(path.join(checksDir, "cloud-init-rendered.yaml"), userData);
record(
  "AC1",
  "cloud-init-rendered-bytes",
  "模板渲染出的 user_data 非空（字节数大于 0）",
  "true",
  String(userData.length > 0),
  "docs/checks/cloud-init-rendered.yaml"
);

// ------------------------------------------------- AC4: replacement, not in-place edit
// Build a synthetic prior state out of plan A so the next plan has something to
// replace. Only the instances are needed: the assertion is about their lifecycle.
const plannedChild = (planJson.planned_values.root_module.child_modules || []).find(
  (module) => module.address === "module.compute"
);
const stateResources = [];
for (const resource of plannedChild ? plannedChild.resources : []) {
  if (resource.type === "terraform_data") {
    // terraform_data keeps dynamically typed arguments as {value, type} pairs in
    // state, so the synthesized entry has to use the same encoding.
    const attributes = {
      id: "0d1f5b2c-0000-4000-8000-00000000a001",
      input: null,
      output: null,
      store: null,
      triggers_replace: {
        value: String(resource.values.triggers_replace),
        type: "string",
      },
    };
    stateResources.push({
      module: "module.compute",
      mode: "managed",
      type: "terraform_data",
      name: resource.name,
      provider: "provider[\"terraform.io/builtin/terraform\"]",
      instances: [{ schema_version: 0, attributes, sensitive_attributes: [], identity_schema_version: 0 }],
    });
    continue;
  }
  if (resource.type !== "alicloud_instance") continue;
  const attributes = { ...resource.values };
  const index = resource.index ?? 0;
  attributes.id = "i-synthetic" + (resource.name === "app" ? "a" : "o") + index + "0001";
  attributes.private_ip = resource.name === "app" ? "172.20.1." + (10 + index) : "172.20.9.10";
  attributes.status = "Running";
  attributes.os_name = "Ubuntu 24.04 64 bit";
  attributes.os_type = "linux";
  attributes.create_time = "2026-11-20T08:00Z";
  stateResources.push({
    module: "module.compute",
    mode: "managed",
    type: "alicloud_instance",
    name: resource.name,
    provider: "provider[\"registry.terraform.io/aliyun/alicloud\"]",
    instances: [{ index_key: index, schema_version: 0, attributes, sensitive_attributes: [] }],
  });
}
const statePath = path.join(workdir, "terraform.tfstate");
const priorState = {
  version: 4,
  terraform_version: (version.output.match(/v?([0-9]+\.[0-9]+\.[0-9]+)/) || [])[1] || "1.6.0",
  serial: 3,
  lineage: "7f3c1a2e-0000-4000-8000-00000000a4c4",
  outputs: {},
  resources: stateResources,
};
fs.writeFileSync(statePath, JSON.stringify(priorState, null, 2));

const planB = plan("b", imageB);
fs.writeFileSync(
  path.join(checksDir, "plan-b.log"),
  "$ terraform " + planB.args.join(" ") + "\n" + planB.output + "\n[exit code: " + planB.code + "]\n"
);
if (planB.code !== 0) {
  console.log("plan B failed, see docs/checks/plan-b.log");
  console.log("exit_code=" + planB.code);
  process.exit(planB.code || 1);
}

const showB = JSON.parse(run(["show", "-json", planB.outFile]).output);
const instanceChangesB = (showB.resource_changes || []).filter((change) => change.type === "alicloud_instance");
const actionsB = instanceChangesB.map((change) => (change.change.actions || []).join(","));

const expectedActions = "create,delete";
const allReplacing = actionsB.length > 0 && actionsB.every((actions) => actions === expectedActions);
record(
  "AC4",
  "plan-replace-actions",
  "image_id 变更后每台实例的计划动作顺序",
  expectedActions,
  allReplacing ? expectedActions : actionsB.join(";") || "none",
  "docs/checks/plan-b.log"
);

const replacedByTrigger = (planB.output.match(/alicloud_instance\.[a-z]+\[?[0-9]*\]? will be replaced due to changes in replace_triggered_by/g) || []).length;
record(
  "AC4",
  "plan-replace-reason",
  "plan 中实例替换原因为 replace_triggered_by 的节点数",
  String(instanceChangesB.length),
  String(replacedByTrigger),
  "docs/checks/plan-b.log"
);

const destroyMatch = planB.output.match(/([0-9]+) to destroy/);
record(
  "AC4",
  "plan-destroys-old-nodes",
  "plan 计划销毁的资源数（3 台旧实例 + 被替换的标记资源）",
  String(instanceChangesB.length + 1),
  String(destroyMatch ? destroyMatch[1] : -1),
  "docs/checks/plan-b.log"
);

const createMatch = planB.output.match(/([0-9]+) to add/);
record(
  "AC4",
  "plan-creates-new-nodes",
  "plan 计划新建实例数（至少等于旧实例数，先建后删）",
  String(instanceChangesB.length),
  String(createMatch ? Math.min(Number(createMatch[1]), instanceChangesB.length) : -1),
  "docs/checks/plan-b.log"
);

// --------------------------------------------- negative: image pin rejects "latest"
const negative = plan("latest", imageLatest);
fs.writeFileSync(
  path.join(checksDir, "plan-latest-rejected.log"),
  "$ terraform " + negative.args.join(" ") + "\n" + negative.output + "\n[exit code: " + negative.code + "]\n"
);
const rejectedLatest = negative.code !== 0 && /latest/i.test(negative.output);
record(
  "AC4",
  "plan-latest-rejected-negative",
  "反向对照：image_id 使用 latest 时 plan 被拒绝",
  "true",
  String(rejectedLatest),
  "docs/checks/plan-latest-rejected.log"
);

// ------------------------------------------------------------------------- output
const failed = results.filter((row) => !row.ok);
for (const row of results) {
  console.log(
    [row.ok ? "PASS" : "FAIL", row.ac.padEnd(4), row.id.padEnd(30), row.item].join(" | ") +
      " | 期望=" + row.expected + " | 实测=" + row.actual + " | 证据=" + row.evidence
  );
}
console.log("");
console.log("checks=" + results.length + " passed=" + (results.length - failed.length) + " failed=" + failed.length);

fs.writeFileSync(
  path.join(checksDir, "plan-semantics.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), terraform: version.output.trim(), checks: results }, null, 2) + "\n"
);

for (const artifact of ["plan-a.tfplan", "plan-b.tfplan", "plan-latest.tfplan"]) {
  const file = path.join(workdir, artifact);
  if (fs.existsSync(file)) fs.rmSync(file);
}

for (const artifact of ["terraform.tfstate", "terraform.tfstate.backup"]) {
  const file = path.join(workdir, artifact);
  if (fs.existsSync(file)) fs.rmSync(file);
}

console.log("exit_code=" + (failed.length === 0 ? 0 : 1));
process.exit(failed.length === 0 ? 0 : 1);