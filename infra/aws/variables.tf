variable "name" {
  description = "Name prefix for every resource."
  type        = string
  default     = "devcontinuity"
}

variable "region" {
  description = "AWS region, e.g. eu-west-1."
  type        = string
}

# ---- Network: the company's existing VPC ----
variable "vpc_id" {
  description = "VPC to deploy into."
  type        = string
}

variable "public_subnet_ids" {
  description = "At least two public subnets (different zones) for the load balancer."
  type        = list(string)
}

variable "private_subnet_ids" {
  description = "At least two private subnets (different zones) for the containers, database and file system. They need outbound internet (NAT) for AI providers and image pulls."
  type        = list(string)
}

variable "allowed_cidrs" {
  description = "Who may reach the load balancer. Default: anywhere (sign-in still required)."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

# ---- Address and certificate ----
variable "domain_name" {
  description = "Public host name, e.g. ai.example.com. Point a DNS record at the alb_dns_name output."
  type        = string
}

variable "certificate_arn" {
  description = "ACM certificate for domain_name, in this region."
  type        = string
}

# ---- Single sign-on (OIDC app registered in Entra ID, Okta or Google Workspace) ----
# Redirect URI to register with the identity provider: https://<domain_name>/oauth2/idpresponse
variable "oidc_issuer" {
  type = string
}

variable "oidc_authorization_endpoint" {
  type = string
}

variable "oidc_token_endpoint" {
  type = string
}

variable "oidc_user_info_endpoint" {
  type = string
}

variable "oidc_client_id" {
  type = string
}

variable "oidc_client_secret" {
  type      = string
  sensitive = true
}

# ---- Sizes ----
variable "image_tag" {
  description = "Tag of the devcontinuity-server image pushed to the ECR repository this creates."
  type        = string
  default     = "latest"
}

variable "web_count" {
  type    = number
  default = 2
}

variable "worker_count" {
  description = "Worker copies. They share the queue safely (work is leased to one worker at a time)."
  type        = number
  default     = 1
}

variable "web_cpu" {
  type    = number
  default = 1024
}

variable "web_memory" {
  type    = number
  default = 2048
}

variable "worker_cpu" {
  type    = number
  default = 1024
}

variable "worker_memory" {
  type    = number
  default = 2048
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.medium"
}

variable "db_allocated_storage" {
  description = "Initial database storage in GB (grows automatically up to 10x)."
  type        = number
  default     = 50
}

variable "db_multi_az" {
  type    = bool
  default = true
}

variable "log_retention_days" {
  type    = number
  default = 30
}

# ---- Server-side CLI agent runs (isolated Fargate task per run) ----
variable "company_repo_url" {
  description = "HTTPS URL of the company repository cloned fresh into each isolated agent run (leave empty to use document tasks only)."
  type        = string
  default     = ""
}

variable "company_repo_ref" {
  description = "Optional branch or tag to clone for isolated agent runs."
  type        = string
  default     = ""
}

variable "runner_cpu" {
  type    = number
  default = 1024
}

variable "runner_memory" {
  type    = number
  default = 2048
}
