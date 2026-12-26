#!/usr/bin/env bash

require_local_docker() {
  local endpoint
  if [[ -n "${DOCKER_CONTEXT:-}" || -z "${DOCKER_HOST:-}" ]]; then
    endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' "$(docker context show)") || return 1
  else
    endpoint=$DOCKER_HOST
  fi
  case "$endpoint" in
    unix:///*|npipe:////./pipe/*) ;;
    *) echo 'Development scripts require a local Docker socket.' >&2; return 1 ;;
  esac
}
