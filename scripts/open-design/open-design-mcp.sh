#!/bin/sh
# MCP do Open Design para este OpenBot (09/12/2026).
# Conecta pela ponte SSH da VPS do Easypanel (usuario odmcp). A chave abaixo so
# abre o Open Design desta pessoa, sem apagar e sem geracao automatica.
# No app: Marketplace > Apps > Add MCP server > programa = caminho deste arquivo.
exec /usr/bin/ssh -T -i /data/.ssh/open-design \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile=/data/.ssh/known_hosts_open_design \
  -o ServerAliveInterval=30 -o ConnectTimeout=20 \
  odmcp@187.77.235.227
