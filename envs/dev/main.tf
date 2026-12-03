provider "alicloud" {
  region = var.region

  # Credentials are read from the environment only:
  #   ALICLOUD_ACCESS_KEY, ALICLOUD_SECRET_KEY (and optionally ALICLOUD_SECURITY_TOKEN).
  # Never put them in a tfvars file or in a committed variable default.
}

resource "alicloud_vpc" "main" {
  vpc_name   = "${var.name_prefix}-vpc"
  cidr_block = var.vpc_cidr
  tags       = var.tags
}

resource "alicloud_vswitch" "app" {
  count = length(var.availability_zones)

  vpc_id       = alicloud_vpc.main.id
  cidr_block   = cidrsubnet(var.vpc_cidr, 8, count.index + 1)
  zone_id      = var.availability_zones[count.index]
  vswitch_name = "${var.name_prefix}-app-${count.index + 1}"
  tags         = var.tags
}

resource "alicloud_vswitch" "ops" {
  vpc_id       = alicloud_vpc.main.id
  cidr_block   = cidrsubnet(var.vpc_cidr, 8, 9)
  zone_id      = var.availability_zones[0]
  vswitch_name = "${var.name_prefix}-ops-1"
  tags         = var.tags
}

# cmk_data: the customer managed key that encrypts every node disk.
resource "alicloud_kms_key" "data" {
  description            = "cmk_data: disk encryption key for ${var.name_prefix} compute nodes."
  pending_window_in_days = 7
  deletion_protection    = "Disabled"
  tags                   = var.tags
}

resource "alicloud_oss_bucket" "media" {
  bucket = var.media_bucket_name
  tags   = var.tags
}

resource "alicloud_oss_bucket" "other" {
  bucket = var.other_bucket_name
  tags   = var.tags
}

module "compute" {
  source = "../../modules/compute"

  name_prefix                = var.name_prefix
  vpc_id                     = alicloud_vpc.main.id
  availability_zones         = var.availability_zones
  app_vswitch_ids            = alicloud_vswitch.app[*].id
  ops_vswitch_id             = alicloud_vswitch.ops.id
  instance_type              = var.instance_type
  ops_instance_type          = var.ops_instance_type
  image_id                   = var.image_id
  app_node_count             = var.app_node_count
  ssh_public_keys            = var.ssh_public_keys
  data_disk_gb               = var.data_disk_gb
  system_disk_gb             = var.system_disk_gb
  data_cmk_id                = alicloud_kms_key.data.id
  account_id                 = var.account_id
  media_bucket_name          = alicloud_oss_bucket.media.bucket
  instance_role_name         = var.instance_role_name
  security_group_name        = var.security_group_name
  ssh_ingress_cidr           = var.ssh_ingress_cidr
  app_ingress_cidr           = var.app_ingress_cidr
  egress_allowlist_cidrs     = var.egress_allowlist_cidrs
  enable_deletion_protection = var.enable_deletion_protection
  tags                       = var.tags
}