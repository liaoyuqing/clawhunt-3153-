locals {
  ops_instance_type = coalesce(var.ops_instance_type, var.instance_type)
  zone_count        = length(var.availability_zones)

  common_tags = merge(var.tags, {
    ManagedBy = "terraform"
    Module    = "modules/compute"
  })

  # Every node renders its own cloud-init document. The document is a replacement-
  # forcing argument of alicloud_instance, so editing the template produces new
  # nodes in the next plan instead of an in-place change on running machines.
  app_user_data = [
    for index in range(var.app_node_count) : templatefile("${path.module}/templates/cloud-init.yaml.tftpl", {
      hostname                   = "${var.name_prefix}-app-${format("%02d", index + 1)}"
      node_role                  = "app"
      deploy_user                = var.deploy_user
      ssh_public_keys            = var.ssh_public_keys
      timezone                   = var.timezone
      ntp_servers                = var.ntp_servers
      docker_mirror_url          = var.docker_mirror_url
      docker_compose_min_version = var.docker_compose_min_version
      docker_log_max_size        = var.docker_log_max_size
      docker_log_max_file        = var.docker_log_max_file
      journald_system_max_use    = var.journald_system_max_use
      journald_runtime_max_use   = var.journald_runtime_max_use
      app_ports                  = [22, var.app_port]
    })
  ]

  ops_user_data = templatefile("${path.module}/templates/cloud-init.yaml.tftpl", {
    hostname                   = "${var.name_prefix}-ops-01"
    node_role                  = "ops"
    deploy_user                = var.deploy_user
    ssh_public_keys            = var.ssh_public_keys
    timezone                   = var.timezone
    ntp_servers                = var.ntp_servers
    docker_mirror_url          = var.docker_mirror_url
    docker_compose_min_version = var.docker_compose_min_version
    docker_log_max_size        = var.docker_log_max_size
    docker_log_max_file        = var.docker_log_max_file
    journald_system_max_use    = var.journald_system_max_use
    journald_runtime_max_use   = var.journald_runtime_max_use
    app_ports                  = [22, var.app_port]
  })
}

# Replacement marker.
#
# The provider updates image_id and user_data in place on a running instance. That is
# not an acceptable way to change the operating system image or the bootstrap script of
# a production node: the machine would keep running with a half applied configuration
# and no clean rollback. This helper records everything that has to produce a brand new
# node, and both instance resources watch it through replace_triggered_by, so changing
# the image or the cloud-init template renders "must be replaced" in the plan (create the
# new node first, then destroy the old one) instead of an in-place update.
resource "terraform_data" "node_revision" {
  # A single digest on purpose: the marker only has to change when the image or the
  # rendered cloud-init document changes, it is never used as a value.
  triggers_replace = sha256(jsonencode({
    image_id      = var.image_id
    app_user_data = local.app_user_data
    ops_user_data = local.ops_user_data
  }))
}

# Application compute nodes. They carry no public address: bandwidth 0 and no EIP
# association anywhere in the module, so the only way in is the private subnet.
resource "alicloud_instance" "app" {
  count = var.app_node_count

  instance_name     = "${var.name_prefix}-app-${format("%02d", count.index + 1)}"
  host_name         = "${var.name_prefix}-app-${format("%02d", count.index + 1)}"
  description       = "Application compute node: Docker runtime, private network only."
  instance_type     = var.instance_type
  image_id          = var.image_id
  availability_zone = var.availability_zones[count.index % local.zone_count]
  vswitch_id        = var.app_vswitch_ids[count.index % length(var.app_vswitch_ids)]
  security_groups   = [alicloud_security_group.app.id]

  # No public IP. 0 means the instance is created on the private network only and
  # both inbound and outbound internet traffic have to run through the NAT gateway.
  internet_max_bandwidth_out = 0

  # Both disks are encrypted with the customer managed key cmk_data.
  system_disk_category   = var.system_disk_category
  system_disk_size       = var.system_disk_gb
  system_disk_encrypted  = true
  system_disk_kms_key_id = var.data_cmk_id

  data_disks {
    name                 = "${var.name_prefix}-app-${format("%02d", count.index + 1)}-data"
    category             = var.data_disk_category
    size                 = var.data_disk_gb
    encrypted            = true
    kms_key_id           = var.data_cmk_id
    delete_with_instance = true
  }

  # Metadata service hardening: IMDSv2 only, one hop, so a compromised container
  # cannot read the role credentials through a forwarded request.
  http_endpoint               = "enabled"
  http_tokens                 = "required"
  http_put_response_hop_limit = 1

  user_data           = local.app_user_data[count.index]
  deletion_protection = var.enable_deletion_protection

  tags = merge(local.common_tags, {
    Role = "app"
    Node = format("%02d", count.index + 1)
  })

  lifecycle {
    # Replacement strategy requested by the platform: build the new node, join it to
    # the load balancer, drain the old one, then destroy it. user_data is deliberately
    # absent from ignore_changes so a template edit replaces the node instead of
    # mutating a running machine.
    create_before_destroy = true

    # A changed image version or a changed cloud-init document must produce a new node.
    replace_triggered_by = [terraform_data.node_revision]

    precondition {
      condition     = length(var.app_vswitch_ids) == length(var.availability_zones)
      error_message = "app_vswitch_ids must contain exactly one subnet per availability zone, in the same order."
    }

    precondition {
      condition     = length(var.app_vswitch_ids) >= 2 ? length(var.availability_zones) >= 2 : true
      error_message = "Production spreads the application nodes over two availability zones; provide two zones and two subnets."
    }
  }
}

# Operations node: monitoring agent and log shipping. One instance, private network only.
resource "alicloud_instance" "ops" {
  count = 1

  instance_name     = "${var.name_prefix}-ops-01"
  host_name         = "${var.name_prefix}-ops-01"
  description       = "Operations node: monitoring and log shipping."
  instance_type     = local.ops_instance_type
  image_id          = var.image_id
  availability_zone = var.availability_zones[0]
  vswitch_id        = var.ops_vswitch_id
  security_groups   = [alicloud_security_group.app.id]

  internet_max_bandwidth_out = 0

  system_disk_category   = var.system_disk_category
  system_disk_size       = var.system_disk_gb
  system_disk_encrypted  = true
  system_disk_kms_key_id = var.data_cmk_id

  data_disks {
    name                 = "${var.name_prefix}-ops-01-data"
    category             = var.data_disk_category
    size                 = var.data_disk_gb
    encrypted            = true
    kms_key_id           = var.data_cmk_id
    delete_with_instance = true
  }

  http_endpoint               = "enabled"
  http_tokens                 = "required"
  http_put_response_hop_limit = 1

  user_data           = local.ops_user_data
  deletion_protection = var.enable_deletion_protection

  tags = merge(local.common_tags, {
    Role = "ops"
    Node = "01"
  })

  lifecycle {
    create_before_destroy = true

    # Same contract as the application nodes: new image or new user_data means a new
    # operations node, never an in-place change.
    replace_triggered_by = [terraform_data.node_revision]
  }
}

# Instance RAM role attachment. The role itself is declared in ram.tf; attaching it
# through the dedicated attachment resource keeps the node free of deprecated
# arguments. The application reads STS credentials from the metadata service, so the
# attachment is applied right after the instance is created.
resource "alicloud_ecs_ram_role_attachment" "app" {
  count = var.app_node_count

  instance_id   = alicloud_instance.app[count.index].id
  ram_role_name = alicloud_ram_role.app.role_name

  depends_on = [alicloud_ram_role_policy_attachment.app]
}

resource "alicloud_ecs_ram_role_attachment" "ops" {
  instance_id   = alicloud_instance.ops[0].id
  ram_role_name = alicloud_ram_role.app.role_name

  depends_on = [alicloud_ram_role_policy_attachment.app]
}
