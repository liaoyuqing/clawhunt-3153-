output "app_private_ips" {
  description = "Planned private IPs; unknown until apply."
  value       = module.compute.app_private_ips
}

output "public_ips" {
  description = "Planned public IPs; always empty."
  value       = module.compute.public_ips
}

output "instance_role_name" {
  description = "Planned instance role name."
  value       = module.compute.instance_role_name
}