# Each Terraform workspace is one forum instance, named like its directory
# under config/instances/. Its forum.json holds the names below.
locals {
  instance = terraform.workspace
  forum    = jsondecode(file("${path.module}/../config/instances/${local.instance}/forum.json"))

  aws_profile         = local.forum.aws.profile
  aws_region          = local.forum.aws.region
  project_name        = local.forum.aws.projectName
  bucket_name         = local.forum.aws.privateBucket
  public_bucket_name  = local.forum.aws.publicBucket
  staging_bucket_name = local.forum.aws.stagingBucket
  forum_zone          = local.forum.aws.zone
  forum_addresses     = concat([local.forum.address], try(local.forum.aliases, []))
  forum_domain        = local.forum.domain
}

variable "environment" {
  description = "Environment name, also the API stage in the webhook and upload URLs"
  type        = string
  default     = "prod"
}

variable "staging_days" {
  description = "Days an uploaded PDF waits for a statement before it is deleted"
  type        = number
  default     = 30
}
