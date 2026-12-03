# sg_app is shared by the application nodes and the operations node. Only two
# inbound ports exist: 22 for the operations network and 8000 for the load balancer.
# No rule accepts a /0 source, and there is no rule for the Docker API port.
resource "alicloud_security_group" "app" {
  security_group_name = var.security_group_name
  vpc_id              = var.vpc_id
  description         = "sg_app: SSH from the operations network and the application port from the load balancer only."

  tags = merge(local.common_tags, { Name = var.security_group_name })
}

resource "alicloud_security_group_rule" "ssh_ingress" {
  type              = "ingress"
  ip_protocol       = "tcp"
  nic_type          = "intranet"
  policy            = "accept"
  port_range        = "22/22"
  priority          = 1
  security_group_id = alicloud_security_group.app.id
  cidr_ip           = var.ssh_ingress_cidr
  description       = "SSH for the deploy user, operations network only."
}

resource "alicloud_security_group_rule" "app_ingress" {
  type              = "ingress"
  ip_protocol       = "tcp"
  nic_type          = "intranet"
  policy            = "accept"
  port_range        = "${var.app_port}/${var.app_port}"
  priority          = 1
  security_group_id = alicloud_security_group.app.id
  cidr_ip           = var.app_ingress_cidr
  description       = "Application traffic, load balancer subnet only."
}

# Egress is an explicit allowlist instead of a catch-all rule: the VPC range covers
# internal services and the Alibaba Cloud service range covers the internal package
# and image mirrors, the metadata service and the KMS endpoints.
resource "alicloud_security_group_rule" "egress_allowlist" {
  count = length(var.egress_allowlist_cidrs)

  type              = "egress"
  ip_protocol       = "all"
  nic_type          = "intranet"
  policy            = "accept"
  port_range        = "-1/-1"
  priority          = 1
  security_group_id = alicloud_security_group.app.id
  cidr_ip           = var.egress_allowlist_cidrs[count.index]
  description       = "Allowlisted destination range for internal mirrors and cloud service endpoints."
}
