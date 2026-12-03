variable "region" {
  description = "Alibaba Cloud region of the development stack."
  type        = string
  default     = "cn-shanghai"
}

variable "name_prefix" {
  description = "Prefix for every resource name in this environment."
  type        = string
  default     = "space-dev"
}

variable "availability_zones" {
  description = "Availability zones used by the development stack. Two zones give the production-like node spread."
  type        = list(string)
  default     = ["cn-shanghai-e", "cn-shanghai-f"]
}

variable "vpc_cidr" {
  description = "CIDR of the development VPC."
  type        = string
  default     = "172.20.0.0/16"
}

variable "instance_type" {
  description = "ECS instance type of the application nodes."
  type        = string
  default     = "ecs.g7.large"
}

variable "ops_instance_type" {
  description = "ECS instance type of the operations node. Null reuses instance_type."
  type        = string
  default     = null
}

variable "image_id" {
  description = "Pinned ECS image for every node. Supplied per environment so a rebuild is always an explicit, reviewable change."
  type        = string
}

variable "app_node_count" {
  description = "Number of application nodes in the development stack."
  type        = number
  default     = 2
}

variable "ssh_public_keys" {
  description = "Public keys authorised for the deploy user."
  type        = list(string)
}

variable "data_disk_gb" {
  description = "Size of the encrypted data disk in GiB."
  type        = number
  default     = 100
}

variable "system_disk_gb" {
  description = "Size of the encrypted system disk in GiB."
  type        = number
  default     = 40
}

variable "account_id" {
  description = "Alibaba Cloud account ID that owns the development stack, used to build the least privilege role policy."
  type        = string
}

variable "instance_role_name" {
  description = "RAM role attached to every node."
  type        = string
  default     = "app-node-role"
}

variable "security_group_name" {
  description = "Name of the shared application security group."
  type        = string
  default     = "sg_app"
}

variable "ssh_ingress_cidr" {
  description = "Internal range allowed to reach SSH."
  type        = string
  default     = "172.20.0.0/16"
}

variable "app_ingress_cidr" {
  description = "Internal range allowed to reach the application port."
  type        = string
  default     = "172.20.0.0/16"
}

variable "egress_allowlist_cidrs" {
  description = "Destination CIDRs the nodes may reach on egress."
  type        = list(string)
  default     = ["172.20.0.0/16", "100.64.0.0/10"]
}

variable "media_bucket_name" {
  description = "Media bucket name for the development stack."
  type        = string
  default     = "space-dev-media"
}

variable "other_bucket_name" {
  description = "Second bucket used as the negative case of the role scope check: the nodes must not be able to read it."
  type        = string
  default     = "space-dev-archive"
}

variable "enable_deletion_protection" {
  description = "Whether ECS deletion protection is on. Development keeps it off so the stack can be destroyed quickly."
  type        = bool
  default     = false
}

variable "tags" {
  description = "Tags applied to every resource of the development stack."
  type        = map(string)
  default = {
    Environment = "dev"
    Platform    = "member-space"
    Stage       = "infra-baseline"
  }
}