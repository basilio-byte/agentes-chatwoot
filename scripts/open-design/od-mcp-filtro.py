#!/usr/bin/env python3
"""Filtro da ponte MCP do Open Design (09/12/2026).

Fica entre o cliente (OpenBot, por SSH) e o MCP oficial do Open Design, que roda
dentro do conteiner. Mensagens JSON-RPC, uma por linha, nos dois sentidos.

- Ferramentas BLOQUEADAS somem do tools/list e, se pedidas assim mesmo, voltam
  com erro sem chegar ao Open Design. Decisao do usuario em 09/12/2026: nada de
  apagar projeto/arquivo, e nada de geracao automatica (start_run e afins gastam
  a cota MAX da Seahub; o login do OpenDesign Cloud e pago).
- O MCP oficial devolve links http://127.0.0.1:7456/... (o endereco de dentro do
  conteiner). Aqui eles viram o endereco publico da instancia, para o agente
  entregar um link que abre.

Uso: od-mcp-filtro.py <url publica> <comando do MCP...>
"""
import json
import os
import subprocess
import sys
import threading

BLOQUEADAS = {
    "delete_project",
    "delete_file",
    "start_run",
    "get_run",
    "cancel_run",
    "list_agents",
    "start_vela_login",
    "get_vela_login_status",
}
LOCAIS = (b"http://127.0.0.1:7456", b"http://localhost:7456")


def main() -> None:
    publico = sys.argv[1].rstrip("/").encode()
    comando = sys.argv[2:]
    filho = subprocess.Popen(comando, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
    trava = threading.Lock()
    saida = sys.stdout.buffer

    def escrever(dados: bytes) -> None:
        with trava:
            saida.write(dados)
            saida.flush()

    def sem_bloqueadas(msg):
        if isinstance(msg, list):
            return [sem_bloqueadas(m) for m in msg]
        if isinstance(msg, dict):
            res = msg.get("result")
            if isinstance(res, dict) and isinstance(res.get("tools"), list):
                res["tools"] = [t for t in res["tools"] if not (isinstance(t, dict) and t.get("name") in BLOQUEADAS)]
        return msg

    def do_open_design() -> None:
        for linha in filho.stdout:
            for local in LOCAIS:
                linha = linha.replace(local, publico)
            try:
                msg = json.loads(linha)
            except ValueError:
                escrever(linha)
                continue
            if b'"tools"' in linha:
                linha = (json.dumps(sem_bloqueadas(msg), ensure_ascii=False, separators=(",", ":")) + "\n").encode()
            escrever(linha)
        saida.flush()
        os._exit(filho.wait())

    threading.Thread(target=do_open_design, daemon=True).start()

    for linha in sys.stdin.buffer:
        try:
            msg = json.loads(linha)
        except ValueError:
            msg = None
        if (
            isinstance(msg, dict)
            and msg.get("method") == "tools/call"
            and isinstance(msg.get("params"), dict)
            and msg["params"].get("name") in BLOQUEADAS
        ):
            recusa = {
                "jsonrpc": "2.0",
                "id": msg.get("id"),
                "result": {
                    "isError": True,
                    "content": [{
                        "type": "text",
                        "text": "Ferramenta desligada nesta conexao com o Open Design (decisao da Seahub). "
                                "Apagar e gerar automaticamente se fazem pelo navegador.",
                    }],
                },
            }
            escrever((json.dumps(recusa, ensure_ascii=False) + "\n").encode())
            continue
        try:
            filho.stdin.write(linha)
            filho.stdin.flush()
        except BrokenPipeError:
            break
    try:
        filho.stdin.close()
    except BrokenPipeError:
        pass
    filho.wait()
    # deixa a thread terminar de repassar o que faltava
    threading.Event().wait(0.5)
    sys.exit(filho.returncode)


if __name__ == "__main__":
    main()
