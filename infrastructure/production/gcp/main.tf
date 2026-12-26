terraform {
  required_version = ">= 1.8, < 2"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "7.17.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
  zone    = var.zone
}

variable "project_id" {
  type = string
}

variable "region" {
  type = string
}

variable "zone" {
  type = string
}

variable "backup_bucket" {
  type = string
}

variable "machine_type" {
  type    = string
  default = "e2-standard-2"
}

resource "google_compute_network" "homeserver" {
  name                    = "openlivemessenger"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "homeserver" {
  name          = "openlivemessenger"
  ip_cidr_range = "10.77.0.0/24"
  network       = google_compute_network.homeserver.id
  region        = var.region
}

resource "google_compute_address" "edge" {
  name   = "openlivemessenger-edge"
  region = var.region
}

resource "google_service_account" "host" {
  account_id   = "openlivemessenger-host"
  display_name = "OpenLiveMessenger backup uploader"
}

resource "google_compute_firewall" "web" {
  name                    = "openlivemessenger-web"
  network                 = google_compute_network.homeserver.id
  source_ranges           = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.host.email]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

resource "google_compute_firewall" "ssh" {
  name                    = "openlivemessenger-iap"
  network                 = google_compute_network.homeserver.id
  source_ranges           = ["35.235.240.0/20"]
  target_service_accounts = [google_service_account.host.email]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

resource "google_compute_disk" "state" {
  name = "openlivemessenger-state"
  type = "pd-balanced"
  zone = var.zone
  size = 100

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_compute_instance" "host" {
  name                = "openlivemessenger"
  machine_type        = var.machine_type
  zone                = var.zone
  deletion_protection = true

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 25
      type  = "pd-balanced"
    }
  }

  attached_disk {
    source      = google_compute_disk.state.id
    device_name = "openlivemessenger-state"
  }

  network_interface {
    subnetwork = google_compute_subnetwork.homeserver.id
    access_config {
      nat_ip = google_compute_address.edge.address
    }
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
    serial-port-enable     = "FALSE"
  }

  service_account {
    email  = google_service_account.host.email
    scopes = ["cloud-platform"]
  }
}

resource "google_storage_bucket" "backup" {
  name                        = var.backup_bucket
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  soft_delete_policy {
    retention_duration_seconds = 0
  }

  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      age = 30
    }
  }
}

resource "google_storage_bucket_iam_member" "upload" {
  bucket = google_storage_bucket.backup.name
  role   = "roles/storage.objectCreator"
  member = "serviceAccount:${google_service_account.host.email}"
}

output "public_ip" {
  value = google_compute_address.edge.address
}

output "backup_bucket" {
  value = google_storage_bucket.backup.name
}
