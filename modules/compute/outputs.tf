output "app_instance_ids" {
  description = "Instance IDs of the application nodes, in creation order."
  value       = alicloud_instance.app[*].id
}

output "app_private_ips" {
  description = "Private IPv4 addresses of the application nodes, in the same order as app_instance_ids."
  value       = alicloud_instance.app[*].private_ip
}

output "ops_instance_id" {
  description = "Instance ID of the operations node."
  value       = alicloud_instance.ops[0].id
}

output "ops_private_ip" {
  description = "Private IPv4 address of the operations node."
  value       = alicloud_instance.ops[0].private_ip
}

output "node_private_ips" {
  description = "All node private IPv4 addresses: application nodes first, operations node last."
  value       = concat(alicloud_instance.app[*].private_ip, [alicloud_instance.ops[0].private_ip])
}

output "public_ips" {
  description = "Always empty. The module never allocates a public address, and this output exists so a reviewer can assert that fact from the plan."
  value       = [for instance in concat(alicloud_instance.app[*], alicloud_instance.ops) : instance.public_ip if instance.public_ip != ""]
}

output "instance_role_name" {
  description = "Name of the RAM role attached to every node."
  value       = alicloud_ram_role.app.role_name
}

output "instance_role_arn" {
  description = "ARN of the RAM role attached to every node."
  value       = alicloud_ram_role.app.arn
}

output "instance_role_policy_name" {
  description = "Name of the least privilege policy attached to the instance role."
  value       = alicloud_ram_policy.app.policy_name
}

output "security_group_id" {
  description = "ID of sg_app, shared by all nodes."
  value       = alicloud_security_group.app.id
}

output "image_id_in_use" {
  description = "Image every node was created from, echoed so the plan records the pinned version."
  value       = var.image_id
}

output "availability_zone_layout" {
  description = "Availability zone each application node lands in, in creation order."
  value       = [for index in range(var.app_node_count) : var.availability_zones[index % length(var.availability_zones)]]
}