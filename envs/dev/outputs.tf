output "app_private_ips" {
  description = "Private IPs of the application nodes."
  value       = module.compute.app_private_ips
}

output "ops_private_ip" {
  description = "Private IP of the operations node."
  value       = module.compute.ops_private_ip
}

output "public_ips" {
  description = "Must stay empty: no node of this stack owns a public address."
  value       = module.compute.public_ips
}

output "instance_role_name" {
  description = "Instance RAM role attached to every node."
  value       = module.compute.instance_role_name
}

output "security_group_id" {
  description = "ID of sg_app."
  value       = module.compute.security_group_id
}

output "media_bucket" {
  description = "Bucket the nodes may access through their role."
  value       = alicloud_oss_bucket.media.bucket
}

output "other_bucket" {
  description = "Bucket the nodes must not be able to access; used by the negative case of the role scope check."
  value       = alicloud_oss_bucket.other.bucket
}

output "vpc_id" {
  description = "Development VPC ID."
  value       = alicloud_vpc.main.id
}