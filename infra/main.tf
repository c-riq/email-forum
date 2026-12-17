terraform {
  required_version = ">= 1.0"
  
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.0"
    }
  }
}

provider "aws" {
  profile = local.aws_profile
  region  = local.aws_region
}

# S3 bucket for storing email data
resource "aws_s3_bucket" "email_data" {
  bucket = local.bucket_name
  
  tags = {
    Name        = "Email Webhook Data"
    Environment = var.environment
  }
}

resource "aws_s3_bucket_versioning" "email_data" {
  bucket = aws_s3_bucket.email_data.id
  
  versioning_configuration {
    status = "Enabled"
  }
}

# Public bucket for statement emails and the forum UI. The webhook only copies
# sanitized statement emails here; email_data must stay private.
resource "aws_s3_bucket" "public" {
  bucket = local.public_bucket_name

  tags = {
    Name        = "Email Forum Public"
    Environment = var.environment
  }
}

resource "aws_s3_bucket_ownership_controls" "public" {
  bucket = aws_s3_bucket.public.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "public" {
  bucket = aws_s3_bucket.public.id

  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = false
  restrict_public_buckets = false
}

resource "aws_s3_bucket_policy" "public_read" {
  bucket     = aws_s3_bucket.public.id
  depends_on = [aws_s3_bucket_public_access_block.public]

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = "*"
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.public.arn}/*"
      },
      {
        Effect    = "Allow"
        Principal = "*"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.public.arn
      }
    ]
  })
}

resource "aws_s3_bucket_cors_configuration" "public" {
  bucket = aws_s3_bucket.public.id

  cors_rule {
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = ["*"]
    allowed_headers = ["*"]
    max_age_seconds = 3600
  }
}

# Forum UI at the forum domain. The zone is managed outside this project.
data "aws_route53_zone" "forum" {
  name         = local.forum_zone
  private_zone = false
}

data "aws_cloudfront_cache_policy" "caching_optimized" {
  name = "Managed-CachingOptimized"
}

resource "aws_acm_certificate" "forum" {
  domain_name       = local.forum_domain
  validation_method = "DNS"

  tags = {
    Name        = local.forum_domain
    Environment = var.environment
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "forum_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.forum.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  name    = each.value.name
  records = [each.value.record]
  ttl     = 60
  type    = each.value.type
  zone_id = data.aws_route53_zone.forum.zone_id
}

resource "aws_acm_certificate_validation" "forum" {
  certificate_arn         = aws_acm_certificate.forum.arn
  validation_record_fqdns = [for record in aws_route53_record.forum_cert_validation : record.fqdn]
}

resource "aws_cloudfront_distribution" "forum" {
  enabled             = true
  is_ipv6_enabled     = true
  default_root_object = "index.html"
  aliases             = [local.forum_domain]
  price_class         = "PriceClass_100"

  origin {
    domain_name = aws_s3_bucket.public.bucket_regional_domain_name
    origin_id   = "public-bucket"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = "public-bucket"
    cache_policy_id        = data.aws_cloudfront_cache_policy.caching_optimized.id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.forum.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  tags = {
    Name        = "Email Forum"
    Environment = var.environment
  }
}

resource "aws_route53_record" "forum_a" {
  zone_id = data.aws_route53_zone.forum.zone_id
  name    = local.forum_domain
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.forum.domain_name
    zone_id                = aws_cloudfront_distribution.forum.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "forum_aaaa" {
  zone_id = data.aws_route53_zone.forum.zone_id
  name    = local.forum_domain
  type    = "AAAA"

  alias {
    name                   = aws_cloudfront_distribution.forum.domain_name
    zone_id                = aws_cloudfront_distribution.forum.hosted_zone_id
    evaluate_target_health = false
  }
}

# IAM role for Lambda
resource "aws_iam_role" "lambda_role" {
  name = "${local.project_name}-lambda-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "lambda.amazonaws.com"
        }
      }
    ]
  })
}

# IAM policy for Lambda to write to S3
resource "aws_iam_role_policy" "lambda_s3_policy" {
  name = "${local.project_name}-lambda-s3-policy"
  role = aws_iam_role.lambda_role.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:PutObjectAcl"
        ]
        Resource = "${aws_s3_bucket.email_data.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = ["${aws_s3_bucket.public.arn}/emails/*", "${aws_s3_bucket.public.arn}/attachments/*"]
      },
      {
        Effect   = "Allow"
        Action   = "s3:GetObject"
        Resource = "${aws_s3_bucket.public.arn}/forum/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.staging.arn}/*"
      }
    ]
  })
}

# Attach basic Lambda execution policy
resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda_role.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Bearer token the mail forwarder (the Apps Script) sends to the webhook.
# A key in use before keys were generated can be kept with
# `terraform import random_password.api_key <key>`, so the settings below may
# not describe it. Rotate with -replace=random_password.api_key.
resource "random_password" "api_key" {
  length  = 43
  special = false

  lifecycle {
    ignore_changes = all
  }
}

# Lambda function
data "archive_file" "lambda_zip" {
  type        = "zip"
  source_dir  = "${path.module}/../email_webhook/lambda/dist"
  output_path = "${path.module}/.build/function.zip"
}

resource "aws_lambda_function" "email_webhook" {
  filename         = data.archive_file.lambda_zip.output_path
  function_name    = "${local.project_name}-webhook"
  role            = aws_iam_role.lambda_role.arn
  handler         = "index.handler"
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256
  runtime         = "nodejs20.x"
  timeout         = 30

  environment {
    variables = {
      S3_BUCKET     = aws_s3_bucket.email_data.id
      PUBLIC_BUCKET  = aws_s3_bucket.public.id
      STAGING_BUCKET = aws_s3_bucket.staging.id
      FORUM_ADDRESSES = join(",", local.forum_addresses)
      API_KEY        = random_password.api_key.result
    }
  }

  tags = {
    Name        = "Email Webhook"
    Environment = var.environment
  }
}

# API Gateway (HTTP API)
resource "aws_apigatewayv2_api" "webhook_api" {
  name          = "${local.project_name}-api"
  protocol_type = "HTTP"
  
  cors_configuration {
    allow_origins = ["*"]
    allow_methods = ["POST", "GET", "OPTIONS"]
    allow_headers = ["content-type"]
  }
}

resource "aws_apigatewayv2_stage" "webhook_stage" {
  api_id      = aws_apigatewayv2_api.webhook_api.id
  name        = var.environment
  auto_deploy = true

  # Uploads need no key, so a rate limit across all callers bounds the cost.
  route_settings {
    route_key              = aws_apigatewayv2_route.upload_route.route_key
    throttling_rate_limit  = 2
    throttling_burst_limit = 10
  }
}

resource "aws_apigatewayv2_integration" "lambda_integration" {
  api_id           = aws_apigatewayv2_api.webhook_api.id
  integration_type = "AWS_PROXY"
  integration_uri  = aws_lambda_function.email_webhook.invoke_arn
  integration_method = "POST"
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "webhook_route" {
  api_id    = aws_apigatewayv2_api.webhook_api.id
  route_key = "POST /webhook"
  target    = "integrations/${aws_apigatewayv2_integration.lambda_integration.id}"
}

resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.email_webhook.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.webhook_api.execution_arn}/*/*"
}

# Uploaded PDFs wait here, private, until a published statement lists their
# hash. The webhook then moves them to the public bucket. The rest expire.
resource "aws_s3_bucket" "staging" {
  bucket = local.staging_bucket_name

  tags = {
    Name        = "Email Forum Staging"
    Environment = var.environment
  }
}

resource "aws_s3_bucket_ownership_controls" "staging" {
  bucket = aws_s3_bucket.staging.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "staging" {
  bucket = aws_s3_bucket.staging.id

  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "staging" {
  bucket = aws_s3_bucket.staging.id

  rule {
    id     = "expire-unpublished-uploads"
    status = "Enabled"

    filter {}

    expiration {
      days = var.staging_days
    }
  }
}

# The upload function may only write to the staging bucket.
resource "aws_iam_role" "upload_role" {
  name = "${local.project_name}-upload-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "lambda.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy" "upload_s3_policy" {
  name = "${local.project_name}-upload-s3-policy"
  role = aws_iam_role.upload_role.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = "${aws_s3_bucket.staging.arn}/*"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "upload_basic" {
  role       = aws_iam_role.upload_role.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_lambda_function" "upload" {
  filename         = data.archive_file.lambda_zip.output_path
  function_name    = "${local.project_name}-upload"
  role             = aws_iam_role.upload_role.arn
  handler          = "index.upload"
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256
  runtime          = "nodejs20.x"
  timeout          = 15
  memory_size      = 256

  environment {
    variables = {
      STAGING_BUCKET = aws_s3_bucket.staging.id
    }
  }

  tags = {
    Name        = "Email Forum Upload"
    Environment = var.environment
  }
}

resource "aws_apigatewayv2_integration" "upload_integration" {
  api_id                 = aws_apigatewayv2_api.webhook_api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.upload.invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "upload_route" {
  api_id    = aws_apigatewayv2_api.webhook_api.id
  route_key = "POST /upload"
  target    = "integrations/${aws_apigatewayv2_integration.upload_integration.id}"
}

resource "aws_lambda_permission" "api_gateway_upload" {
  statement_id  = "AllowAPIGatewayInvokeUpload"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.upload.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.webhook_api.execution_arn}/*/*"
}
