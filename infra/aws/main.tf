# DevContinuity server mode on AWS: one instance per company, in the company's own account.
# ECS Fargate (web + worker) behind an HTTPS load balancer with OIDC single sign-on, RDS Postgres,
# an S3 bucket for office files, EFS for the shared data folder, secrets in Secrets Manager,
# logs in CloudWatch, and an isolated per-run Fargate task definition for server-side CLI agents.
# See docs/DEPLOY-AWS.md.

terraform {
  required_version = ">= 1.6"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 5.70" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Application = "devcontinuity", Name = var.name }
  }
}

locals {
  port  = 3210
  image = "${aws_ecr_repository.app.repository_url}:${var.image_tag}"
}

# ---------------- Encryption key ----------------
# One customer-managed key for everything at rest: database, bucket, file system, secrets and logs.
# The company owns it, can audit every use in CloudTrail, and can revoke it to make the data unreadable.
data "aws_iam_policy_document" "kms" {
  statement {
    sid       = "AccountAdmin"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }
  statement {
    sid       = "CloudWatchLogs"
    actions   = ["kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:DescribeKey"]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["logs.${var.region}.amazonaws.com"]
    }
    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values   = ["arn:aws:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:/ecs/${var.name}"]
    }
  }
}

resource "aws_kms_key" "data" {
  description             = "${var.name}: data at rest"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.kms.json
}

resource "aws_kms_alias" "data" {
  name          = "alias/${var.name}-data"
  target_key_id = aws_kms_key.data.key_id
}

# ---------------- Image registry ----------------
resource "aws_ecr_repository" "app" {
  name                 = "${var.name}-server"
  image_tag_mutability = "MUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
}

# ---------------- Security groups ----------------
resource "aws_security_group" "alb" {
  name   = "${var.name}-alb"
  vpc_id = var.vpc_id
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = var.allowed_cidrs
  }
  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = var.allowed_cidrs
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "app" {
  name   = "${var.name}-app"
  vpc_id = var.vpc_id
  ingress {
    description     = "Web traffic from the load balancer only"
    from_port       = local.port
    to_port         = local.port
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    description = "AI providers, image pulls, AWS APIs"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "db" {
  name   = "${var.name}-db"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.app.id]
  }
}

resource "aws_security_group" "efs" {
  name   = "${var.name}-efs"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 2049
    to_port         = 2049
    protocol        = "tcp"
    security_groups = [aws_security_group.app.id]
  }
}

# Isolated agent runs: no inbound traffic, outbound HTTPS only (AI providers, git host, the app).
# No route to RDS, EFS or the internal app ports.
resource "aws_security_group" "runner" {
  name   = "${var.name}-runner"
  vpc_id = var.vpc_id
  egress {
    description = "HTTPS only: AI providers, git host, company server"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# ---------------- Secrets ----------------
resource "random_password" "db" {
  length  = 32
  special = false
}

resource "random_id" "api_token" {
  byte_length = 32
}

resource "random_id" "vault_key" {
  byte_length = 32
}

resource "aws_secretsmanager_secret" "app" {
  name                    = "${var.name}/app"
  description             = "DevContinuity: database URL, API token and vault key"
  recovery_window_in_days = 7
  kms_key_id              = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "app" {
  secret_id = aws_secretsmanager_secret.app.id
  secret_string = jsonencode({
    DATABASE_URL            = "postgresql://devcontinuity:${random_password.db.result}@${aws_db_instance.db.address}:5432/devcontinuity?sslmode=require"
    DEVCONTINUITY_API_TOKEN = random_id.api_token.hex
    DEVCONTINUITY_VAULT_KEY = random_id.vault_key.b64_std
  })
}

# API keys and git token for isolated server-side agent runs. Update the values in Secrets Manager
# after the first apply (they are intentionally empty in the repository).
resource "aws_secretsmanager_secret" "runner" {
  name                    = "${var.name}/runner"
  description             = "DevContinuity isolated agent runs: AI provider keys and git token"
  recovery_window_in_days = 7
  kms_key_id              = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "runner" {
  secret_id = aws_secretsmanager_secret.runner.id
  secret_string = jsonencode({
    ANTHROPIC_API_KEY = ""
    OPENAI_API_KEY    = ""
    OPENAI_BASE_URL   = ""
    GEMINI_API_KEY    = ""
    GOOGLE_API_KEY    = ""
    GIT_TOKEN         = ""
  })
}

# ---------------- Database ----------------
resource "aws_db_subnet_group" "db" {
  name       = var.name
  subnet_ids = var.private_subnet_ids
}

resource "aws_db_instance" "db" {
  identifier                   = var.name
  engine                       = "postgres"
  engine_version               = "17"
  instance_class               = var.db_instance_class
  allocated_storage            = var.db_allocated_storage
  max_allocated_storage        = var.db_allocated_storage * 10
  storage_type                 = "gp3"
  storage_encrypted            = true
  kms_key_id                   = aws_kms_key.data.arn
  db_name                      = "devcontinuity"
  username                     = "devcontinuity"
  password                     = random_password.db.result
  db_subnet_group_name         = aws_db_subnet_group.db.name
  vpc_security_group_ids       = [aws_security_group.db.id]
  multi_az                     = var.db_multi_az
  backup_retention_period      = 14
  copy_tags_to_snapshot        = true
  deletion_protection          = true
  skip_final_snapshot          = false
  final_snapshot_identifier    = "${var.name}-final"
  performance_insights_enabled = true
  auto_minor_version_upgrade   = true
  apply_immediately            = false

  # Changing the key or the identifier replaces the database: refuse instead (see docs/RUNBOOK.md).
  lifecycle {
    prevent_destroy = true
  }
}

# ---------------- Files ----------------
resource "aws_s3_bucket" "files" {
  bucket_prefix = "${var.name}-files-"
}

resource "aws_s3_bucket_public_access_block" "files" {
  bucket                  = aws_s3_bucket.files.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "files" {
  bucket = aws_s3_bucket.files.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "files" {
  bucket = aws_s3_bucket.files.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "files" {
  bucket = aws_s3_bucket.files.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
    bucket_key_enabled = true
  }
}

# The rest of the data folder (archives, handoffs, knowledge, worktrees) is shared by every copy on EFS.
resource "aws_efs_file_system" "data" {
  creation_token = "${var.name}-data"
  encrypted      = true
  kms_key_id     = aws_kms_key.data.arn

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_efs_mount_target" "data" {
  count           = length(var.private_subnet_ids)
  file_system_id  = aws_efs_file_system.data.id
  subnet_id       = var.private_subnet_ids[count.index]
  security_groups = [aws_security_group.efs.id]
}

resource "aws_efs_access_point" "data" {
  file_system_id = aws_efs_file_system.data.id
  posix_user {
    uid = 10001
    gid = 10001
  }
  root_directory {
    path = "/devcontinuity"
    creation_info {
      owner_uid   = 10001
      owner_gid   = 10001
      permissions = "0750"
    }
  }
}

resource "aws_efs_backup_policy" "data" {
  file_system_id = aws_efs_file_system.data.id
  backup_policy {
    status = "ENABLED"
  }
}

# ---------------- Permissions ----------------
data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Used by ECS itself: pull the image, write logs, read the one app secret.
resource "aws_iam_role" "execution" {
  name               = "${var.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "execution_secret" {
  name = "read-app-secret"
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.app.arn, aws_secretsmanager_secret.runner.arn] },
      { Effect = "Allow", Action = ["kms:Decrypt"], Resource = [aws_kms_key.data.arn] },
    ]
  })
}

# Isolated agent runs have their own task role with no AWS permissions of their own.
resource "aws_iam_role" "runner_task" {
  name               = "${var.name}-runner-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

# Used by the app: its bucket and its file system, nothing else.
resource "aws_iam_role" "task" {
  name               = "${var.name}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy" "task" {
  name = "app"
  role = aws_iam_role.task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:ListBucket"], Resource = [aws_s3_bucket.files.arn] },
      { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource = ["${aws_s3_bucket.files.arn}/*"] },
      { Effect = "Allow", Action = ["kms:Decrypt", "kms:GenerateDataKey"], Resource = [aws_kms_key.data.arn] },
      { Effect = "Allow", Action = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"], Resource = [aws_efs_file_system.data.arn], Condition = { StringEquals = { "elasticfilesystem:AccessPointArn" = aws_efs_access_point.data.arn } } },
      { Effect = "Allow", Action = ["ecs:RunTask"], Resource = [aws_ecs_task_definition.runner.arn] },
      { Effect = "Allow", Action = ["ecs:StopTask", "ecs:DescribeTasks"], Resource = ["arn:aws:ecs:${var.region}:${data.aws_caller_identity.current.account_id}:task/${aws_ecs_cluster.app.name}/*"] },
      { Effect = "Allow", Action = ["iam:PassRole"], Resource = [aws_iam_role.execution.arn, aws_iam_role.runner_task.arn], Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } } },
    ]
  })
}

data "aws_caller_identity" "current" {}

# ---------------- Logs ----------------
resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/${var.name}"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.data.arn
}

# ---------------- Load balancer with single sign-on ----------------
resource "aws_lb" "web" {
  name                       = var.name
  load_balancer_type         = "application"
  subnets                    = var.public_subnet_ids
  security_groups            = [aws_security_group.alb.id]
  drop_invalid_header_fields = true
}

resource "aws_lb_target_group" "web" {
  name        = "${var.name}-web"
  port        = local.port
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id
  health_check {
    path                = "/api/health"
    matcher             = "200"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
  # Live job progress streams from the copy that runs the job.
  stickiness {
    type    = "lb_cookie"
    enabled = true
  }
  deregistration_delay = 30
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.web.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.web.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn

  # Browsers: the load balancer signs people in with the company's identity provider, then
  # forwards with a signed x-amzn-oidc-data header that the app verifies (src/proxy.ts).
  default_action {
    type  = "authenticate-oidc"
    order = 1
    authenticate_oidc {
      issuer                     = var.oidc_issuer
      authorization_endpoint     = var.oidc_authorization_endpoint
      token_endpoint             = var.oidc_token_endpoint
      user_info_endpoint         = var.oidc_user_info_endpoint
      client_id                  = var.oidc_client_id
      client_secret              = var.oidc_client_secret
      scope                      = "openid email profile"
      on_unauthenticated_request = "authenticate"
      session_timeout            = 43200
    }
  }
  default_action {
    type             = "forward"
    order            = 2
    target_group_arn = aws_lb_target_group.web.arn
  }
}

# API clients (CLI, MCP, hooks) send a bearer token instead; the app checks it.
resource "aws_lb_listener_rule" "api_token" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 10
  condition {
    path_pattern {
      values = ["/api/*"]
    }
  }
  condition {
    http_header {
      http_header_name = "Authorization"
      values           = ["Bearer *"]
    }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.web.arn
  }
}

# ---------------- Containers ----------------
resource "aws_ecs_cluster" "app" {
  name = var.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

locals {
  secret = aws_secretsmanager_secret.app.arn
  container = {
    image     = local.image
    essential = true
    environment = [
      { name = "DEVCONTINUITY_MODE", value = "server" },
      { name = "DEVCONTINUITY_PUBLIC_HOST", value = lower(var.domain_name) },
      { name = "DEVCONTINUITY_ALB_ARN", value = aws_lb.web.arn },
      { name = "DEVCONTINUITY_S3_BUCKET", value = aws_s3_bucket.files.bucket },
      { name = "DEVCONTINUITY_PUBLIC_URL", value = "https://${var.domain_name}" },
      { name = "DEVCONTINUITY_RUNNER_CLUSTER", value = aws_ecs_cluster.app.name },
      { name = "DEVCONTINUITY_RUNNER_TASK_DEFINITION", value = aws_ecs_task_definition.runner.arn },
      { name = "DEVCONTINUITY_RUNNER_SUBNETS", value = join(",", var.private_subnet_ids) },
      { name = "DEVCONTINUITY_RUNNER_SECURITY_GROUPS", value = aws_security_group.runner.id },
      { name = "DEVCONTINUITY_RUNNER_CONTAINER", value = "runner" },
      { name = "DEVCONTINUITY_RUNNER_REPO_URL", value = var.company_repo_url },
      { name = "DEVCONTINUITY_RUNNER_REPO_REF", value = var.company_repo_ref },
      { name = "AWS_REGION", value = var.region },
    ]
    secrets = [
      { name = "DATABASE_URL", valueFrom = "${local.secret}:DATABASE_URL::" },
      { name = "DEVCONTINUITY_API_TOKEN", valueFrom = "${local.secret}:DEVCONTINUITY_API_TOKEN::" },
      { name = "DEVCONTINUITY_VAULT_KEY", valueFrom = "${local.secret}:DEVCONTINUITY_VAULT_KEY::" },
    ]
    mountPoints = [{ sourceVolume = "data", containerPath = "/data", readOnly = false }]
  }
  volume = {
    name = "data"
    efs = {
      file_system_id = aws_efs_file_system.data.id
      access_point   = aws_efs_access_point.data.id
    }
  }
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${var.name}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.web_cpu
  memory                   = var.web_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume {
    name = local.volume.name
    efs_volume_configuration {
      file_system_id     = local.volume.efs.file_system_id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = local.volume.efs.access_point
        iam             = "ENABLED"
      }
    }
  }
  container_definitions = jsonencode([merge(local.container, {
    name         = "web"
    portMappings = [{ containerPort = local.port, protocol = "tcp" }]
    logConfiguration = { logDriver = "awslogs", options = { awslogs-group = aws_cloudwatch_log_group.app.name, awslogs-region = var.region, awslogs-stream-prefix = "web" } }
  })])
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${var.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.worker_cpu
  memory                   = var.worker_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume {
    name = local.volume.name
    efs_volume_configuration {
      file_system_id     = local.volume.efs.file_system_id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = local.volume.efs.access_point
        iam             = "ENABLED"
      }
    }
  }
  container_definitions = jsonencode([merge(local.container, {
    name             = "worker"
    command          = ["node", "node_modules/tsx/dist/cli.mjs", "scripts/orchestrator.ts"]
    logConfiguration = { logDriver = "awslogs", options = { awslogs-group = aws_cloudwatch_log_group.app.name, awslogs-region = var.region, awslogs-stream-prefix = "worker" } }
  })])
}

# One isolated Fargate task per server-side CLI agent run (started by the worker / API with RunTask).
resource "aws_ecs_task_definition" "runner" {
  family                   = "${var.name}-runner"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.runner_cpu
  memory                   = var.runner_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.runner_task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  container_definitions = jsonencode([{
    name      = "runner"
    image     = local.image
    essential = true
    command   = ["node", "node_modules/tsx/dist/cli.mjs", "scripts/run-task.ts"]
    environment = [
      { name = "DEVCONTINUITY_MODE", value = "server" },
      { name = "DEVCONTINUITY_DATA_DIR", value = "/tmp/dc-runner" },
      { name = "DEVCONTINUITY_PACKAGED", value = "0" },
      { name = "AWS_REGION", value = var.region },
    ]
    secrets = [
      { name = "ANTHROPIC_API_KEY", valueFrom = "${aws_secretsmanager_secret.runner.arn}:ANTHROPIC_API_KEY::" },
      { name = "OPENAI_API_KEY", valueFrom = "${aws_secretsmanager_secret.runner.arn}:OPENAI_API_KEY::" },
      { name = "OPENAI_BASE_URL", valueFrom = "${aws_secretsmanager_secret.runner.arn}:OPENAI_BASE_URL::" },
      { name = "GEMINI_API_KEY", valueFrom = "${aws_secretsmanager_secret.runner.arn}:GEMINI_API_KEY::" },
      { name = "GOOGLE_API_KEY", valueFrom = "${aws_secretsmanager_secret.runner.arn}:GOOGLE_API_KEY::" },
      { name = "GIT_TOKEN", valueFrom = "${aws_secretsmanager_secret.runner.arn}:GIT_TOKEN::" },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "runner"
      }
    }
  }])
}

resource "aws_ecs_service" "web" {
  name                              = "web"
  cluster                           = aws_ecs_cluster.app.id
  task_definition                   = aws_ecs_task_definition.web.arn
  desired_count                     = var.web_count
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 120
  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = false
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.web.arn
    container_name   = "web"
    container_port   = local.port
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  depends_on = [aws_lb_listener.https, aws_efs_mount_target.data]
}

resource "aws_ecs_service" "worker" {
  name            = "worker"
  cluster         = aws_ecs_cluster.app.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = var.worker_count
  launch_type     = "FARGATE"
  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = false
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  # The web service applies database migrations on start; workers come after it.
  depends_on = [aws_ecs_service.web]
}
