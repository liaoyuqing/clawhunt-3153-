variable "image_id" {
  description = "Image under test. The evidence script plans once with one version and once with another to observe replacement semantics."
  type        = string
}

variable "app_node_count" {
  description = "Application node count under test."
  type        = number
  default     = 2
}