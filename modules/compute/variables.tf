variable "name_prefix" {
  description = "Prefix for every compute resource name and hostname (for example: space-prod)."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,30}$", var.name_prefix))
    error_message = "name_prefix must be 2-31 chars, lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "vpc_id" {
  description = "VPC that hosts both the application and the operations subnets."
  type        = string

  validation {
    condition     = can(regex("^vpc-", var.vpc_id))
    error_message = "vpc_id must be an existing VPC ID (prefix vpc-)."
  }
}

variable "availability_zones" {
  description = "Availability zones the application nodes are spread over. Application node i lands in availability_zones[i % length] ."
  type        = list(string)

  validation {
    condition     = length(var.availability_zones) >= 1 && length(var.availability_zones) <= 6
    error_message = "Provide between 1 and 6 availability zones."
  }
}

variable "app_vswitch_ids" {
  description = "Application subnet IDs, one per entry of availability_zones and in the same order."
  type        = list(string)

  validation {
    condition     = length(var.app_vswitch_ids) >= 1
    error_message = "At least one application subnet ID is required."
  }
}

variable "ops_vswitch_id" {
  description = "Subnet ID for the single operations node that runs monitoring and log shipping."
  type        = string

  validation {
    condition     = can(regex("^vsw-", var.ops_vswitch_id))
    error_message = "ops_vswitch_id must be an existing vSwitch ID (prefix vsw-)."
  }
}

variable "instance_type" {
  description = "ECS instance type for the application nodes (for example: ecs.g7.large)."
  type        = string

  validation {
    condition     = can(regex("^ecs\\.", var.instance_type))
    error_message = "instance_type must be a valid ECS instance type string (prefix ecs.)."
  }
}

variable "ops_instance_type" {
  description = "ECS instance type for the operations node. When null the value of instance_type is reused."
  type        = string
  default     = null

  validation {
    condition     = var.ops_instance_type == null || can(regex("^ecs\\.", var.ops_instance_type))
    error_message = "ops_instance_type must be null or an ECS instance type string (prefix ecs.)."
  }
}

variable "image_id" {
  description = "Digest-pinned ECS image used by every node. The value must identify one concrete image version: the literal string latest is rejected because it would silently change the runtime under a stable plan."
  type        = string

  validation {
    condition     = !can(regex("(?i)latest", var.image_id))
    error_message = "image_id must pin a concrete image version; a value containing latest is rejected."
  }

  validation {
    condition     = can(regex("^[A-Za-z0-9][A-Za-z0-9._-]{3,127}$", var.image_id))
    error_message = "image_id must look like an ECS image ID (m-...) or a public image name ending with .vhd."
  }
}

variable "app_node_count" {
  description = "Number of application nodes. Production keeps the default of 2 with one node in each of two availability zones."
  type        = number
  default     = 2

  validation {
    condition     = var.app_node_count >= 1 && var.app_node_count <= 50 && floor(var.app_node_count) == var.app_node_count
    error_message = "app_node_count must be an integer between 1 and 50."
  }
}

variable "ssh_public_keys" {
  description = "Public keys authorised for the deploy user. Password authentication stays disabled, so at least one key is mandatory."
  type        = list(string)

  validation {
    condition     = length(var.ssh_public_keys) >= 1
    error_message = "At least one SSH public key is required; password login is disabled on every node."
  }

  validation {
    condition     = alltrue([for key in var.ssh_public_keys : can(regex("^(ssh-rsa|ssh-ed25519|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521) ", key))])
    error_message = "Every entry of ssh_public_keys must be an OpenSSH public key line."
  }
}

variable "data_disk_gb" {
  description = "Size in GiB of the encrypted data disk attached to every node."
  type        = number
  default     = 100

  validation {
    condition     = var.data_disk_gb >= 20 && var.data_disk_gb <= 32768
    error_message = "data_disk_gb must be between 20 and 32768 GiB."
  }
}

variable "system_disk_gb" {
  description = "Size in GiB of the encrypted system disk of every node."
  type        = number
  default     = 40

  validation {
    condition     = var.system_disk_gb >= 40 && var.system_disk_gb <= 2048
    error_message = "system_disk_gb must be between 40 and 2048 GiB."
  }
}

variable "system_disk_category" {
  description = "Disk category of the system disk."
  type        = string
  default     = "cloud_essd"

  validation {
    condition     = contains(["cloud_essd", "cloud_essd_entry", "cloud_ssd", "cloud_efficiency"], var.system_disk_category)
    error_message = "system_disk_category must be one of cloud_essd, cloud_essd_entry, cloud_ssd, cloud_efficiency."
  }
}

variable "data_disk_category" {
  description = "Disk category of the data disk."
  type        = string
  default     = "cloud_essd"

  validation {
    condition     = contains(["cloud_essd", "cloud_essd_entry", "cloud_ssd", "cloud_efficiency"], var.data_disk_category)
    error_message = "data_disk_category must be one of cloud_essd, cloud_essd_entry, cloud_ssd, cloud_efficiency."
  }
}

variable "data_cmk_id" {
  description = "KMS customer master key (alias cmk_data) that encrypts the system disk and the data disk of every node."
  type        = string

  validation {
    condition     = length(var.data_cmk_id) >= 8
    error_message = "data_cmk_id must be the key ID of an existing KMS CMK (alias cmk_data)."
  }
}

variable "account_id" {
  description = "Alibaba Cloud account ID used to build the least-privilege RAM policy resource ARNs of the instance role."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{15}$", var.account_id))
    error_message = "account_id must be the 15 digit Alibaba Cloud account ID."
  }
}

variable "media_bucket_name" {
  description = "Object storage bucket the application nodes may read and write through their instance role (the media bucket)."
  type        = string
  default     = "media"

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", var.media_bucket_name))
    error_message = "media_bucket_name must be a valid bucket name."
  }
}

variable "instance_role_name" {
  description = "Name of the instance RAM role attached to every node. The role is the only source of STS credentials on the node."
  type        = string
  default     = "app-node-role"

  validation {
    condition     = can(regex("^[a-zA-Z][a-zA-Z0-9._-]{1,62}$", var.instance_role_name))
    error_message = "instance_role_name must be a valid RAM role name."
  }
}

variable "security_group_name" {
  description = "Name of the shared application security group (sg_app)."
  type        = string
  default     = "sg_app"
}

variable "ssh_ingress_cidr" {
  description = "Source CIDR allowed to reach TCP 22. It must be an internal range of the operations network, never the whole internet."
  type        = string
  default     = "172.20.0.0/16"

  validation {
    condition     = !endswith(var.ssh_ingress_cidr, "/0")
    error_message = "ssh_ingress_cidr must not cover the whole internet; restrict it to the operations network."
  }
}

variable "app_port" {
  description = "TCP port the application listens on and the only application port opened on sg_app."
  type        = number
  default     = 8000

  validation {
    condition     = var.app_port == 8000
    error_message = "app_port is fixed to 8000 by the platform networking standard; change it in a dedicated order if the platform port changes."
  }
}

variable "app_ingress_cidr" {
  description = "Source CIDR allowed to reach the application port, normally the load balancer subnet range."
  type        = string
  default     = "172.20.0.0/16"

  validation {
    condition     = !endswith(var.app_ingress_cidr, "/0")
    error_message = "app_ingress_cidr must not cover the whole internet; publish the service through the load balancer instead."
  }
}

variable "egress_allowlist_cidrs" {
  description = "Destination CIDRs the nodes may reach on egress. Defaults to the VPC range plus the Alibaba Cloud internal service range, which covers the internal apt and image mirrors, the metadata service and the KMS endpoints. Add the CIDR of any other internal mirror you rely on; the module never opens egress to the whole internet."
  type        = list(string)
  default     = ["172.20.0.0/16", "100.64.0.0/10"]

  validation {
    condition     = length(var.egress_allowlist_cidrs) >= 1 && alltrue([for cidr in var.egress_allowlist_cidrs : !endswith(cidr, "/0")])
    error_message = "egress_allowlist_cidrs must contain at least one CIDR and must never contain a /0 route."
  }
}

variable "deploy_user" {
  description = "Operator account created by cloud-init. It is the only account allowed to log in over SSH and it authenticates by key only."
  type        = string
  default     = "deploy"

  validation {
    condition     = can(regex("^[a-z_][a-z0-9_-]{1,30}$", var.deploy_user))
    error_message = "deploy_user must be a valid lowercase Linux account name."
  }
}

variable "docker_log_max_size" {
  description = "Maximum size of one Docker JSON log file before rotation."
  type        = string
  default     = "50m"

  validation {
    condition     = can(regex("^[0-9]+[kmg]$", var.docker_log_max_size))
    error_message = "docker_log_max_size must look like 50m."
  }
}

variable "docker_log_max_file" {
  description = "Number of rotated Docker JSON log files kept per container."
  type        = number
  default     = 5

  validation {
    condition     = var.docker_log_max_file >= 1 && var.docker_log_max_file <= 20
    error_message = "docker_log_max_file must be between 1 and 20."
  }
}

variable "journald_system_max_use" {
  description = "Upper bound of the persistent journal on disk."
  type        = string
  default     = "2G"
}

variable "journald_runtime_max_use" {
  description = "Upper bound of the volatile journal in memory."
  type        = string
  default     = "256M"
}

variable "ntp_servers" {
  description = "NTP sources configured for chrony. Defaults to the Alibaba Cloud internal NTP service, which is reachable from the private network."
  type        = list(string)
  default     = ["ntp.cloud.aliyuncs.com"]

  validation {
    condition     = length(var.ntp_servers) >= 1
    error_message = "At least one NTP server is required."
  }
}

variable "timezone" {
  description = "System time zone of every node."
  type        = string
  default     = "Asia/Shanghai"
}

variable "docker_mirror_url" {
  description = "Base URL of the Docker CE package repository. Defaults to the Alibaba Cloud internal mirror so that installation works without public egress."
  type        = string
  default     = "https://mirrors.cloud.aliyuncs.com/docker-ce"
}

variable "docker_compose_min_version" {
  description = "Minimum docker compose plugin version cloud-init accepts. Provisioning fails loudly when the installed plugin is older."
  type        = string
  default     = "2.29.0"
}
variable "enable_deletion_protection" {
  description = "Whether ECS deletion protection is enabled on the nodes. Keep it true for production, false for disposable development stacks."
  type        = bool
  default     = false
}

variable "tags" {
  description = "Tags applied to every resource created by this module."
  type        = map(string)
  default     = {}
}