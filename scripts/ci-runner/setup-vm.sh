#!/bin/bash
# Runs as root in the outer VM. Installs Incus and the network that job containers use. Safe to run again.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -qy incus btrfs-progs jq

# Incus needs this to filter bridged traffic by address.
echo br_netfilter > /etc/modules-load.d/ci-runner.conf
modprobe br_netfilter

incus storage show jobs >/dev/null 2>&1 || incus storage create jobs btrfs size=80GiB </dev/null

# Everything that is not the public internet: the home network, the tailnet, this VM and the Mac (192.168.5.2).
blocked=0.0.0.0/8,10.0.0.0/8,100.64.0.0/10,127.0.0.0/8,169.254.0.0/16,172.16.0.0/12,192.0.0.0/24,192.0.2.0/24,192.88.99.0/24,192.168.0.0/16,198.18.0.0/15,198.51.100.0/24,203.0.113.0/24,224.0.0.0/3
incus network acl show public-only >/dev/null 2>&1 || incus network acl create public-only </dev/null
incus network acl edit public-only <<YAML
egress:
  - action: reject
    destination: $blocked
    state: enabled
  - action: allow
    destination: 0.0.0.0/0
    state: enabled
ingress: []
YAML

incus network show jobs0 >/dev/null 2>&1 || incus network create jobs0 ipv4.address=10.77.0.1/24 ipv4.nat=true ipv6.address=none </dev/null
# The Mac's resolver knows names on the home network and the tailnet, so jobs ask a public one.
incus network set jobs0 \
  raw.dnsmasq="$(printf 'no-resolv\nserver=1.1.1.1\nserver=8.8.8.8')" \
  security.acls=public-only \
  security.acls.default.egress.action=reject \
  security.acls.default.ingress.action=reject

incus profile show job >/dev/null 2>&1 || incus profile create job </dev/null
# Chromium's sandbox needs user namespaces, and a container cannot change this setting itself.
printf 'kernel.apparmor_restrict_unprivileged_userns=0\nkernel.panic=10\n' > /etc/sysctl.d/60-ci-runner.conf
sysctl --quiet --load /etc/sysctl.d/60-ci-runner.conf

incus profile edit job <<YAML
config:
  boot.autostart: "false"
  limits.cpu: "${JOB_CPUS:?}"
  limits.memory: ${JOB_MEMORY:?}
  limits.memory.swap: "false"
  limits.processes: "10000"
  # systemd in Ubuntu 26.04 does not start without nesting.
  security.nesting: "true"
  # No two containers share user ids, so a job that leaves one is nobody in the next.
  security.idmap.isolated: "true"
devices:
  root:
    type: disk
    path: /
    pool: jobs
    size: 40GiB
  eth0:
    type: nic
    network: jobs0
    security.port_isolation: "true"
    security.mac_filtering: "true"
    security.ipv4_filtering: "true"
    security.ipv6_filtering: "true"
YAML
