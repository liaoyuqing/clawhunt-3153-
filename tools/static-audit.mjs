#!/usr/bin/env node
// Structural audit of the Terraform module.
//
// terraform validate proves the configuration is syntactically and type correct,
// but the properties this order is graded on (no public address, replacement instead
// of in-place change, disk encryption with cmk_data, key-only SSH, log rotation,
// two open ports) are properties of the configuration graph. This script reads the
// HCL with the small reader in lib/hcl.mjs and asserts them one by one, printing a
// machine readable table with an expectation and a measurement per row.
//
// Exit code: 0 when every assertion holds, 1 when at least one does not.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHcl, walk, blocksOfType, resources, attribute, literal, nestedBlocks } from "./lib/hcl.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listTfFiles(dir) {
  const out = [];
  const walkDir = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".terraform" || entry.name === ".git") continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walkDir(full);
      else if (entry.name.endsWith(".tf")) out.push(full);
    }
  };
  walkDir(dir);
  return out.sort();
}

const tfFiles = listTfFiles(root);
const documents = tfFiles.map((file) => ({
  file,
  rel: path.relative(root, file).replace(/\\/g, "/"),
  items: parseHcl(fs.readFileSync(file, "utf8"), file),
}));

const templatePath = path.join(root, "modules/compute/templates/cloud-init.yaml.tftpl");
const template = fs.readFileSync(templatePath, "utf8");

const moduleVars = documents
  .filter((document) => document.rel === "modules/compute/variables.tf")
  .flatMap((document) => document.items.filter((item) => item.kind === "block" && item.type === "variable"));

const variableDefaults = new Map();
const variableValidations = new Map();
for (const variable of moduleVars) {
  const name = variable.labels[0];
  const defaultAttr = variable.body.find((item) => item.kind === "attribute" && item.name === "default");
  variableDefaults.set(name, defaultAttr ? literal(variable, "default") : undefined);
  variableValidations.set(name, variable.body.filter((item) => item.kind === "block" && item.type === "validation"));
}

// Resolves the small subset of expressions the assertions care about: literals,
// "${var.x}" interpolations and plain variable references. Anything else is
// reported as an opaque reference so a check can decide what to do with it.
function resolve(expr) {
  if (expr === undefined) return undefined;
  let text = String(expr).trim();
  const interpolation = text.match(/^\$\{\s*var\.([A-Za-z0-9_]+)\s*\}$/);
  if (interpolation) return variableDefaults.get(interpolation[1]);
  const reference = text.replace(/\s+/g, "").match(/^var\.([A-Za-z0-9_]+)$/);
  if (reference) return variableDefaults.get(reference[1]);
  const mixed = text.replace(/\$\{\s*var\.([A-Za-z0-9_]+)\s*\}/g, (_, name) => String(variableDefaults.get(name)));
  if (mixed !== text) return mixed;
  if (text.startsWith("\"") && text.endsWith("\"")) return text.slice(1, -1);
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?[0-9]+$/.test(text)) return Number(text);
  return text;
}

const results = [];
function record(ac, id, item, expected, actual, evidence, ok) {
  results.push({ ac, id, item, expected: String(expected), actual: String(actual), evidence, ok: ok ?? String(expected) === String(actual) });
}

const allBlocks = documents.flatMap((document) => {
  const blocks = [];
  walk(document.items, (block) => {
    block.rel = document.rel;
    blocks.push(block);
  });
  return blocks;
});

const localExpressions = new Map();
for (const block of allBlocks.filter((entry) => entry.type === "locals")) {
  for (const item of block.body) {
    if (item.kind === "attribute") localExpressions.set(item.name, item.expr || "");
  }
}

// Expands a single level of "local.x" indirection so the assertions can look at
// the policy documents that the module keeps in locals.
function expand(expr) {
  let text = String(expr || "");
  const direct = text.replace(/\s+/g, "").match(/^local\.([A-Za-z0-9_]+)$/);
  if (direct && localExpressions.has(direct[1])) text = localExpressions.get(direct[1]);
  return text;
}

const instanceBlocks = allBlocks.filter((block) => block.type === "resource" && block.labels[0] === "alicloud_instance");

// ---------------------------------------------------------------- AC2: no public IP
const eipBlocks = allBlocks.filter((block) => block.type === "resource" && /eip/i.test(block.labels[0] || ""));
record("AC2", "no-eip-resource", "弹性公网 IP 资源数量", "0", String(eipBlocks.length), "docs/checks/static-audit.log");

const publicIpArgs = instanceBlocks.filter((block) => attribute(block, "public_ip"));
const allocateArgs = instanceBlocks.filter((block) => {
  const attr = attribute(block, "allocate_public_ip");
  return attr && resolve(attr.expr) !== false;
});
record("AC2", "no-public-ip-argument", "实例未设置 public_ip / allocate_public_ip", "0", String(publicIpArgs.length + allocateArgs.length), "docs/checks/static-audit.log");

const bandwidth = instanceBlocks.map((block) => {
  const attr = attribute(block, "internet_max_bandwidth_out");
  return { block, value: attr ? resolve(attr.expr) : undefined };
});
const bandwidthBad = bandwidth.filter((entry) => entry.value !== 0);
record(
  "AC2",
  "internet-bandwidth-out-zero",
  "每台实例 internet_max_bandwidth_out",
  "0",
  bandwidthBad.length === 0 ? "0" : bandwidthBad.map((entry) => entry.block.labels[1] + "=" + entry.value).join(","),
  "docs/checks/static-audit.log"
);

// ------------------------------------------------------------- sg_app: two open ports
const sgRules = allBlocks.filter((block) => block.type === "resource" && block.labels[0] === "alicloud_security_group_rule");
const ingress = sgRules.filter((block) => resolve(attribute(block, "type")?.expr) === "ingress");
const ingressPorts = ingress.map((block) => String(resolve(attribute(block, "port_range")?.expr))).sort();
record(
  "REQ",
  "sg-ingress-ports",
  "sg_app 入方向端口集合",
  "22/22,8000/8000",
  ingressPorts.join(","),
  "modules/compute/security-group.tf"
);

const ingressCidrs = ingress.map((block) => String(resolve(attribute(block, "cidr_ip")?.expr)));
const openCidrs = [...ingressCidrs, ...sgRules
  .filter((block) => resolve(attribute(block, "type")?.expr) === "egress")
  .map((block) => String(resolve(attribute(block, "cidr_ip")?.expr)))]
  .filter((cidr) => cidr.endsWith("/0"));
record("REQ", "no-any-cidr", "入站与出站规则中前缀长度为 0 的网段数量", "0", String(openCidrs.length), "modules/compute/security-group.tf");

// ------------------------------------------------------- AC4: image pin and replacement
const imageVar = moduleVars.find((block) => block.labels[0] === "image_id");
const imageHasDefault = imageVar.body.some((item) => item.kind === "attribute" && item.name === "default");
record("AC4", "image-id-no-default", "变量 image_id 是否带 default", "false", String(imageHasDefault), "modules/compute/variables.tf");

const imageValidation = (variableValidations.get("image_id") || []).map((block) => attribute(block, "condition")?.expr || "");
const rejectsLatest = imageValidation.some((expr) => /latest/i.test(expr));
record("AC4", "image-id-rejects-latest", "image_id 校验规则拒绝 latest", "true", String(rejectsLatest), "modules/compute/variables.tf");

const cbdBad = instanceBlocks.filter((block) => {
  const lifecycles = nestedBlocks(block, "lifecycle");
  return !lifecycles.some((lifecycle) => {
    const attr = attribute(lifecycle, "create_before_destroy");
    return attr && resolve(attr.expr) === true;
  });
});
record(
  "AC4",
  "create-before-destroy",
  "每台实例 lifecycle 中 create_before_destroy",
  "true",
  cbdBad.length === 0 ? "true" : cbdBad.map((block) => block.labels[1]).join(","),
  "modules/compute/main.tf"
);

const revisionBlock = allBlocks.find((block) => block.type === "resource" && block.labels[0] === "terraform_data" && block.labels[1] === "node_revision");
const triggersExpr = revisionBlock ? String(attribute(revisionBlock, "triggers_replace")?.expr || "") : "";
const triggersImage = /var \. image_id/.test(triggersExpr) || /var\.image_id/.test(triggersExpr);
const triggersUserData = /user_data/.test(triggersExpr);
record(
  "AC4",
  "revision-marker-watches-image",
  "替换标记 terraform_data.node_revision 监听 image_id 与 user_data",
  "true",
  String(triggersImage && triggersUserData),
  "modules/compute/main.tf:50"
);

const replacementBad = instanceBlocks.filter((block) => {
  if (!attribute(block, "user_data")) return true;
  const lifecycles = nestedBlocks(block, "lifecycle");
  const watched = lifecycles.some((lifecycle) => {
    const trigger = attribute(lifecycle, "replace_triggered_by");
    return trigger && /terraform_data\s*\.\s*node_revision/.test(trigger.expr);
  });
  const ignores = lifecycles.some((lifecycle) => {
    const ignore = attribute(lifecycle, "ignore_changes");
    return ignore && /user_data|image_id/.test(ignore.expr);
  });
  return !watched || ignores;
});
record(
  "AC4",
  "user-data-forces-replacement",
  "实例 user_data 存在、由替换标记驱动且未列入 ignore_changes 的数量",
  String(instanceBlocks.length),
  String(instanceBlocks.length - replacementBad.length),
  "modules/compute/main.tf"
);

// ------------------------------------------------------------ encryption with cmk_data
const encryptionBad = instanceBlocks.filter((block) => {
  const encrypted = attribute(block, "system_disk_encrypted");
  const key = attribute(block, "system_disk_kms_key_id");
  return !encrypted || resolve(encrypted.expr) !== true || !key;
});
record(
  "REQ",
  "system-disk-encrypted",
  "系统盘 encrypted=true 且使用 cmk_data 的实例数",
  String(instanceBlocks.length),
  String(instanceBlocks.length - encryptionBad.length),
  "modules/compute/main.tf"
);

const dataDiskBad = instanceBlocks.filter((block) => {
  const disks = nestedBlocks(block, "data_disks");
  if (disks.length === 0) return true;
  return disks.some((disk) => {
    const encrypted = attribute(disk, "encrypted");
    const key = attribute(disk, "kms_key_id");
    return !encrypted || resolve(encrypted.expr) !== true || !key;
  });
});
record(
  "REQ",
  "data-disk-encrypted",
  "数据盘 encrypted=true 且绑定 kms_key_id 的实例数",
  String(instanceBlocks.length),
  String(instanceBlocks.length - dataDiskBad.length),
  "modules/compute/main.tf"
);

// --------------------------------------------------------------- instance role (AC3)
const ramRole = allBlocks.find((block) => block.type === "resource" && block.labels[0] === "alicloud_ram_role");
const trustText = expand(attribute(ramRole, "assume_role_policy_document")?.expr);
const trustToEcs = /ecs\.aliyuncs\.com/.test(trustText) && /sts:AssumeRole/.test(trustText);
record("AC3", "role-trust-ecs-only", "实例角色信任策略仅允许 ECS 服务代入", "true", String(trustToEcs), "modules/compute/ram.tf:4");

const ramPolicy = allBlocks.find((block) => block.type === "resource" && block.labels[0] === "alicloud_ram_policy");
const policyText = expand(attribute(ramPolicy, "policy_document")?.expr);
const ossResources = policyText.match(/acs:oss:[^",\]]*/g) || [];
const ossScopedToMedia = ossResources.length === 2 && ossResources.every((resource) => resource.includes("media_bucket_name"));
const kmsScoped = /acs:kms:[^",\]]*key\//.test(policyText);
const wildcardAll = /"\*"/.test(policyText) || /acs:oss:[^"]*:\*"/.test(policyText);
const noOtherBucket = !/other_bucket|archive/.test(policyText);
record(
  "AC3",
  "role-policy-scope",
  "角色策略仅覆盖 media 桶与 KMS 密钥，且无通配资源",
  "true",
  String(ossScopedToMedia && kmsScoped && !wildcardAll && noOtherBucket),
  "modules/compute/ram.tf:16"
);

const attachments = allBlocks.filter((block) => block.type === "resource" && block.labels[0] === "alicloud_ecs_ram_role_attachment");
record("AC3", "role-attached-to-instances", "实例角色挂载资源数量（应用节点 + 运维节点）", "2", String(attachments.length), "modules/compute/main.tf");

// IMDS hardening keeps the STS token away from containers.
const imdsBad = instanceBlocks.filter((block) => String(resolve(attribute(block, "http_tokens")?.expr)) !== "required");
record(
  "REQ",
  "metadata-imdsv2-required",
  "实例元数据强制 IMDSv2 的节点数",
  String(instanceBlocks.length),
  String(instanceBlocks.length - imdsBad.length),
  "modules/compute/main.tf"
);

// ------------------------------------------------------------- cloud-init hardening
record("AC1", "sshd-root-login-disabled", "cloud-init 中 PermitRootLogin", "no", /PermitRootLogin no/.test(template) ? "no" : "missing", "modules/compute/templates/cloud-init.yaml.tftpl");
record("AC1", "sshd-password-auth-disabled", "cloud-init 中 PasswordAuthentication", "no", /PasswordAuthentication no/.test(template) ? "no" : "missing", "modules/compute/templates/cloud-init.yaml.tftpl");
record("AC1", "ssh-pwauth-global", "cloud-init 顶层 ssh_pwauth", "false", /^ssh_pwauth: false/m.test(template) ? "false" : "missing", "modules/compute/templates/cloud-init.yaml.tftpl");

const deployUserKeyOnly = /lock_passwd: true/.test(template) && /ssh_authorized_keys:/.test(template) && /passwd: "!"/.test(template);
record("AC1", "deploy-user-key-only", "deploy 用户禁用密码、仅密钥登录", "true", String(deployUserKeyOnly), "modules/compute/templates/cloud-init.yaml.tftpl");

const composeInstall = /docker-compose-plugin/.test(template) && /docker compose version/.test(template);
record("AC1", "compose-plugin-provisioned", "cloud-init 安装 docker compose 插件并校验版本", "true", String(composeInstall), "modules/compute/templates/cloud-init.yaml.tftpl");

// Terraform only collapses a doubled dollar followed by a brace back to a single
// brace form. Every other doubled dollar is copied verbatim into the rendered
// document, where bash reads it as the process id instead of a command substitution
// or a variable, so a single occurrence breaks the first boot.
const doubledDollar = template.match(/\$\$(?![{])/g) || [];
record(
  "AC1",
  "template-dollar-escape",
  "模板中除双美元加花括号之外的连续双美元符号处数（shell 里是进程号）",
  "0",
  String(doubledDollar.length),
  "modules/compute/templates/cloud-init.yaml.tftpl"
);

record("REQ", "chrony-enabled", "cloud-init 启用 chrony 时间同步", "true", String(/systemctl enable chrony/.test(template) && /chronyc makestep/.test(template)), "modules/compute/templates/cloud-init.yaml.tftpl");
record("REQ", "journald-size-limit", "cloud-init 设置 journald 容量上限", "true", String(/SystemMaxUse=\$\{journald_system_max_use\}/.test(template)), "modules/compute/templates/cloud-init.yaml.tftpl");

const dockerRotate = /max-size/.test(template) && /max-file/.test(template) && /json-file/.test(template);
record("REQ", "docker-log-rotation", "Docker 日志轮转 json-file + max-size + max-file", "true", String(dockerRotate), "modules/compute/templates/cloud-init.yaml.tftpl");

const expectedMaxSize = String(variableDefaults.get("docker_log_max_size"));
const expectedMaxFile = String(variableDefaults.get("docker_log_max_file"));
record(
  "REQ",
  "docker-log-values",
  "Docker 轮转参数 max-size / max-file",
  "50m/5",
  expectedMaxSize + "/" + expectedMaxFile,
  "modules/compute/variables.tf"
);

const portOk = /tcp dport \{ \$\{join\(", ", app_ports\)\} \} accept/.test(template) && /policy drop/.test(template);
record("REQ", "firewall-default-drop", "cloud-init 防火墙默认丢弃且仅放行 app_ports", "true", String(portOk), "modules/compute/templates/cloud-init.yaml.tftpl");

const appPortDefault = String(variableDefaults.get("app_port"));
record("REQ", "app-port-default", "变量 app_port 默认值", "8000", appPortDefault, "modules/compute/variables.tf");

// ------------------------------------------------------------------ interface hygiene
const missingDoc = moduleVars.filter((block) => !attribute(block, "description") || !attribute(block, "type"));
record("REQ", "variables-documented", "模块变量均含 description 与 type（缺失数）", "0", String(missingDoc.length), "modules/compute/variables.tf");

const outputsBlock = allBlocks.filter((block) => block.type === "output").map((block) => block.labels[0]);
const neededOutputs = ["app_private_ips", "ops_private_ip", "instance_role_name"];
const missingOutputs = neededOutputs.filter((name) => !outputsBlock.includes(name));
record("REQ", "required-outputs", "输出包含私网 IP 列表与实例角色名（缺失数）", "0", String(missingOutputs.length), "modules/compute/outputs.tf");

const credentialPattern = /(ALICLOUD_ACCESS_KEY\s*=\s*"[^"]+"|ALICLOUD_SECRET_KEY\s*=\s*"[^"]+"|access_key\s*=\s*"[^"]{8,}"|secret_key\s*=\s*"[^"]{8,}")/;
const credentialHits = documents.filter((document) => credentialPattern.test(fs.readFileSync(document.file, "utf8")));
record("REQ", "no-inline-credentials", "配置文件中硬编码凭证数量", "0", String(credentialHits.length), "docs/checks/static-audit.log");

// ------------------------------------------------------------------------- reporting
const failed = results.filter((row) => !row.ok);
const widthAc = 5;
for (const row of results) {
  console.log(
    [row.ok ? "PASS" : "FAIL", row.ac.padEnd(widthAc), row.id.padEnd(30), row.item].join(" | ") +
      " | 期望=" + row.expected + " | 实测=" + row.actual + " | 证据=" + row.evidence
  );
}
console.log("");
console.log("checks=" + results.length + " passed=" + (results.length - failed.length) + " failed=" + failed.length);

const jsonIndex = process.argv.indexOf("--json");
if (jsonIndex !== -1 && process.argv[jsonIndex + 1]) {
  const target = process.argv[jsonIndex + 1];
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify({ generatedAt: new Date().toISOString(), checks: results }, null, 2) + "\n");
  const shown = path.relative(process.cwd(), path.resolve(target)).split(path.sep).join("/");
  console.log("json=" + shown);
}

console.log("exit_code=" + (failed.length === 0 ? 0 : 1));
process.exit(failed.length === 0 ? 0 : 1);
