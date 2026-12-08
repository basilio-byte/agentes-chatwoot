#!/usr/bin/env python3
"""Reinício semanal dos OpenClaws da equipe (pedido do usuário em 08/12/2026).

Por quê: o gateway de cada OpenClaw incha com a idade do processo (7,2 GB em 31
dias no do Diego), e no do Nathã e no da Duda processos `dbus-daemon` se acumulam
(8.273 em 24 dias no do Nathã, 3,4 GB). Sem swap, o servidor chegou a 1,9 GB
livres em 08/12. Reiniciar devolve cada um a ~2-3 GB.

Como: um contêiner por vez, na ordem abaixo. Depois de cada `docker restart`,
espera o "gateway ready" no log do dia do OpenClaw (o `docker logs` não mostra
essa linha), com horário DEPOIS do reinício. Não voltou em ESPERA_MAX_S: avisa no
espaço do Google Chat do vigia de modelos (o mesmo que só recebe problema) e segue
para o próximo.

Nunca liga contêiner parado: o do Guilherme (2bpu) está parado a pedido dele, e
`docker restart` num parado o ligaria. Por isso a lista é fechada E o estado é
conferido antes.

Uso: reinicio-semanal-openclaw [--dry-run] [--conferir]
  --dry-run   não reinicia nem envia; mostra o que faria
  --conferir  só lê: último "gateway ready" de cada um e a memória

Roda no SERVIDOR DOS OPENCLAWS (não aqui). Instalação lá:
  /usr/local/bin/reinicio-semanal-openclaw   (este arquivo, chmod 755)
  /etc/cron.d/reinicio-openclaw:
    30 7 * * 0 root /usr/bin/flock -n /run/reinicio-openclaw.lock /usr/bin/python3 /usr/local/bin/reinicio-semanal-openclaw >> /var/log/reinicio-openclaw.log 2>&1
Domingo 07:30 UTC = 04:30 em São Paulo: a janela sem agendamentos dos
OpenClaws (03h e 03h10 têm rotinas; o Diego tem domingo 22h e 23h; o Nathã
volta às 05h). Leva ~20 min. Desligar: apagar o arquivo do cron.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone

# Ordem: do que mais cresce para o que menos cresce.
CONTEINERES = [
    ("xqxb", "Nathã"),
    ("lr9a", "Diego"),
    ("fkv5", "Régis"),
    ("8bgs", "Duda"),
]
ESPERA_MAX_S = 12 * 60
INTERVALO_S = 10
ARQUIVO_WEBHOOK = "/root/.config/vigia-openclaw/webhook"

DRY = "--dry-run" in sys.argv
SO_CONFERIR = "--conferir" in sys.argv


def agora():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def log(msg):
    print(f"[{agora()}] {msg}", flush=True)


def sh(args, timeout=120):
    r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def nome(cid):
    return f"openclaw-{cid}-openclaw-1"


def rodando(c):
    rc, out = sh(["docker", "inspect", "-f", "{{.State.Running}}", c])
    return rc == 0 and out.strip() == "true"


def memoria_disponivel_mb():
    with open("/proc/meminfo") as f:
        for linha in f:
            if linha.startswith("MemAvailable:"):
                return int(linha.split()[1]) // 1024
    return -1


def uso_do_conteiner(c):
    rc, out = sh(["docker", "stats", "--no-stream", "--format", "{{.MemUsage}}", c], timeout=60)
    return out.strip().split(" / ")[0] if rc == 0 else "?"


def contar_dbus(c):
    rc, out = sh(["docker", "exec", c, "pgrep", "-c", "dbus-daemon"], timeout=30)
    return out.strip() if out.strip().isdigit() else "0"


def ultimo_ready(c):
    """Instante (epoch) do último "gateway ready" no log mais recente, ou None."""
    script = (
        "f=$(ls -t /tmp/openclaw/openclaw-*.log 2>/dev/null | head -1); "
        "[ -n \"$f\" ] && grep '\"gateway ready\"' \"$f\" | tail -1"
    )
    rc, out = sh(["docker", "exec", c, "sh", "-c", script], timeout=30)
    linha = out.strip().splitlines()[-1] if out.strip() else ""
    if not linha:
        return None
    try:
        t = json.loads(linha).get("time", "")
        return datetime.fromisoformat(t).timestamp()
    except Exception:
        return None


def gateway_vivo(c):
    rc, _ = sh(["docker", "exec", c, "pgrep", "-f", "openclaw-gateway"], timeout=30)
    return rc == 0


def avisar(texto):
    if DRY:
        log(f"(dry-run) aviso que iria ao Google Chat: {texto}")
        return
    try:
        url = open(ARQUIVO_WEBHOOK).read().strip()
        req = urllib.request.Request(
            url,
            data=json.dumps({"text": texto}).encode(),
            headers={"Content-Type": "application/json; charset=UTF-8"},
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            log(f"aviso enviado ao Google Chat ({r.status})")
    except Exception as e:  # o log continua sendo o rastro
        log(f"FALHA ao enviar aviso ao Google Chat: {type(e).__name__}: {e}")


def conferir():
    log(f"memória disponível: {memoria_disponivel_mb()} MB")
    for cid, pessoa in CONTEINERES:
        c = nome(cid)
        r = ultimo_ready(c)
        quando = datetime.fromtimestamp(r, timezone.utc).strftime("%Y-%m-%d %H:%M UTC") if r else "nunca"
        log(f"{cid} ({pessoa}): rodando={rodando(c)} gateway={gateway_vivo(c)} "
            f"último ready={quando} usa={uso_do_conteiner(c)} dbus={contar_dbus(c)}")


def reiniciar(cid, pessoa):
    c = nome(cid)
    if not rodando(c):
        log(f"{cid} ({pessoa}): PARADO, não mexo (reiniciar o ligaria)")
        return True
    antes = uso_do_conteiner(c)
    dbus = contar_dbus(c)
    if DRY:
        log(f"{cid} ({pessoa}): (dry-run) reiniciaria; usa {antes}, dbus={dbus}")
        return True
    t0 = time.time()
    rc, out = sh(["docker", "restart", "-t", "60", c], timeout=180)
    if rc != 0:
        log(f"{cid} ({pessoa}): docker restart FALHOU: {out.strip()[:300]}")
        avisar(f"⚠️ Reinício semanal dos OpenClaws: o `docker restart` do OpenClaw do "
               f"{pessoa} ({cid}) falhou. Conferir no servidor 187.77.51.109.")
        return False
    while time.time() - t0 < ESPERA_MAX_S:
        time.sleep(INTERVALO_S)
        r = ultimo_ready(c)
        if r and r >= t0 - 5 and gateway_vivo(c):
            time.sleep(20)  # deixa assentar antes de medir
            log(f"{cid} ({pessoa}): pronto em {int(r - t0)} s; usava {antes} (dbus={dbus}), "
                f"agora {uso_do_conteiner(c)}")
            return True
    log(f"{cid} ({pessoa}): gateway NÃO ficou pronto em {ESPERA_MAX_S // 60} min "
        f"(contêiner rodando={rodando(c)}, gateway={gateway_vivo(c)})")
    avisar(f"⚠️ Reinício semanal dos OpenClaws: o gateway do OpenClaw do {pessoa} ({cid}) "
           f"não ficou pronto {ESPERA_MAX_S // 60} min depois do reinício. Os agentes dessa "
           f"pessoa podem estar fora do ar. Conferir: `docker exec {c} ps -eo args | grep "
           f"openclaw-gateway` no servidor 187.77.51.109.")
    return False


def main():
    if SO_CONFERIR:
        conferir()
        return 0
    log(f"início{' (dry-run)' if DRY else ''}; memória disponível: {memoria_disponivel_mb()} MB")
    falhas = 0
    for cid, pessoa in CONTEINERES:
        try:
            if not reiniciar(cid, pessoa):
                falhas += 1
        except Exception as e:
            falhas += 1
            log(f"{cid} ({pessoa}): erro inesperado: {type(e).__name__}: {e}")
            avisar(f"⚠️ Reinício semanal dos OpenClaws: erro inesperado no do {pessoa} ({cid}): "
                   f"{type(e).__name__}. Conferir o log /var/log/reinicio-openclaw.log.")
    log(f"fim; falhas={falhas}; memória disponível: {memoria_disponivel_mb()} MB")
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main())
