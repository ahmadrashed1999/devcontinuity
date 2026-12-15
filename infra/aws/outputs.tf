output "alb_dns_name" {
  description = "Point domain_name at this (CNAME, or a Route 53 alias)."
  value       = aws_lb.web.dns_name
}

output "ecr_repository_url" {
  description = "Push the devcontinuity-server image here."
  value       = aws_ecr_repository.app.repository_url
}

output "app_secret_arn" {
  description = "Secrets Manager secret holding DATABASE_URL, DEVCONTINUITY_API_TOKEN and DEVCONTINUITY_VAULT_KEY."
  value       = aws_secretsmanager_secret.app.arn
}

output "runner_secret_arn" {
  description = "Secrets Manager secret for isolated agent runs (AI provider keys and git token); fill it in after the first apply."
  value       = aws_secretsmanager_secret.runner.arn
}

output "runner_task_definition_arn" {
  value = aws_ecs_task_definition.runner.arn
}

output "files_bucket" {
  value = aws_s3_bucket.files.bucket
}

output "log_group" {
  value = aws_cloudwatch_log_group.app.name
}

output "oidc_redirect_uri" {
  description = "Register this as the redirect URI of the OIDC app in your identity provider."
  value       = "https://${var.domain_name}/oauth2/idpresponse"
}

output "kms_key_arn" {
  description = "Customer-managed KMS key that encrypts the database, bucket, file system, secrets and logs."
  value       = aws_kms_key.data.arn
}
