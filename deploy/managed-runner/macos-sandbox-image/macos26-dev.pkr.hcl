# macos26-dev's first half: the pinned Cirrus base, booted as its own `admin` user, and guest-setup.sh run in it as root.
# It is the shape of cirruslabs/macos-image-templates' templates/base.pkr.hcl (MIT). bake.sh runs it and does the rest.
packer {
  required_plugins {
    tart = {
      source  = "github.com/cirruslabs/tart"
      version = "= 1.21.0" # image.lock's
    }
  }
}

variable "base" { type = string }
variable "vm" { type = string }
variable "payload" { type = string }
variable "xcode" { type = string }
variable "brew_remove" { type = string }

source "tart-cli" "image" {
  vm_base_name = var.base
  vm_name      = var.vm
  cpu_count    = 4
  memory_gb    = 4
  headless     = true
  disable_vnc  = true
  ssh_username = "admin"
  ssh_password = "admin"
  ssh_timeout  = "5m"

  run_extra_args = ["--dir=${var.xcode}:ro,tag=orbit-xcode"]
}

build {
  sources = ["source.tart-cli.image"]

  provisioner "file" {
    source      = "${var.payload}/"
    destination = "/private/tmp"
  }

  provisioner "shell" {
    inline = ["sudo env 'BREW_REMOVE=${var.brew_remove}' /bin/bash /private/tmp/orbit-image/guest-setup.sh"]
  }
}
