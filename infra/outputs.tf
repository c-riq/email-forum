output "webhook_url" {
  description = "The webhook endpoint URL"
  value       = "${aws_apigatewayv2_api.webhook_api.api_endpoint}/${aws_apigatewayv2_stage.webhook_stage.name}/webhook"
}

output "upload_url" {
  description = "Endpoint the forum uploads PDFs to"
  value       = "${aws_apigatewayv2_api.webhook_api.api_endpoint}/${aws_apigatewayv2_stage.webhook_stage.name}/upload"
}

output "s3_bucket_name" {
  description = "S3 bucket name for email data"
  value       = aws_s3_bucket.email_data.id
}

output "lambda_function_name" {
  description = "Lambda function name"
  value       = aws_lambda_function.email_webhook.function_name
}

output "public_bucket_name" {
  description = "Public S3 bucket for statement emails and the forum UI"
  value       = aws_s3_bucket.public.id
}

output "forum_distribution_id" {
  description = "CloudFront distribution serving the forum UI"
  value       = aws_cloudfront_distribution.forum.id
}

output "forum_url" {
  description = "Forum UI URL"
  value       = "https://${local.forum_domain}"
}

output "api_key" {
  description = "Bearer token for the webhook. Show it with: terraform output -raw api_key"
  value       = random_password.api_key.result
  sensitive   = true
}
