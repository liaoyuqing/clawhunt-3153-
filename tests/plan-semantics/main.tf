# Plan-semantics harness.
#
# This root module calls modules/compute with fixed synthetic identifiers so the
# plan can be produced and inspected without a cloud account. It never talks to the
# Alibaba Cloud API: a plan on an empty state only builds the change graph, and the
# checks under tools/ read that graph from terraform show -json.
#
# No resource of this harness is ever applied. Values below are synthetic.

provider "alicloud" {
  region = "cn-shanghai"
}

module "compute" {
  source = "../../modules/compute"

  name_prefix        = "space-plan-check"
  vpc_id             = "vpc-0000000000000000a"
  availability_zones = ["cn-shanghai-e", "cn-shanghai-f"]
  app_vswitch_ids    = ["vsw-0000000000000000a", "vsw-0000000000000000b"]
  ops_vswitch_id     = "vsw-0000000000000000c"

  instance_type     = "ecs.g7.large"
  image_id          = var.image_id
  app_node_count    = var.app_node_count
  data_disk_gb      = 100
  data_cmk_id       = "key-00000000-0000-4000-8000-00000000000a"
  account_id        = "123456789012345"
  media_bucket_name = "space-plan-check-media"

  ssh_public_keys = ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPltvY6wahJGnzVphRmD/lSYySJf0fqQnU6SynHJGi8g plan-check"]

  ssh_ingress_cidr       = "172.20.0.0/16"
  app_ingress_cidr       = "172.20.0.0/16"
  egress_allowlist_cidrs = ["172.20.0.0/16", "100.64.0.0/10"]

  tags = {
    Environment = "plan-check"
    Purpose     = "offline-plan"
  }
}