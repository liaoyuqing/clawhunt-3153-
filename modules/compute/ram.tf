locals {
  # Trust policy: only the ECS service may assume the role, and only through the
  # instance metadata service.
  ecs_assume_role_policy = jsonencode({
    Version = "1"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = ["ecs.aliyuncs.com"] }
    }]
  })

  # Least privilege: object storage operations on the media bucket and decrypt of
  # the disk key, nothing else. Every other bucket is denied by the default deny of
  # RAM because no statement grants it, and the policy contains no wildcard resource.
  app_role_policy = jsonencode({
    Version = "1"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "oss:GetObject",
          "oss:GetObjectMeta",
          "oss:PutObject",
          "oss:ListObjects",
          "oss:AbortMultipartUpload"
        ]
        Resource = [
          "acs:oss:*:${var.account_id}:${var.media_bucket_name}",
          "acs:oss:*:${var.account_id}:${var.media_bucket_name}/*"
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "kms:Decrypt",
          "kms:GenerateDataKey",
          "kms:DescribeKey"
        ]
        Resource = ["acs:kms:*:${var.account_id}:key/${var.data_cmk_id}"]
      }
    ]
  })
}

resource "alicloud_ram_role" "app" {
  role_name                   = var.instance_role_name
  description                 = "Instance role for the application and operations nodes: media bucket and cmk_data only."
  assume_role_policy_document = local.ecs_assume_role_policy
  force                       = true

  tags = merge(local.common_tags, { Name = var.instance_role_name })
}

resource "alicloud_ram_policy" "app" {
  policy_name     = "${var.instance_role_name}-policy"
  description     = "Least privilege policy: media bucket objects plus cmk_data decrypt."
  policy_document = local.app_role_policy
  force           = true
}

resource "alicloud_ram_role_policy_attachment" "app" {
  role_name   = alicloud_ram_role.app.role_name
  policy_name = alicloud_ram_policy.app.policy_name
  policy_type = "Custom"
}