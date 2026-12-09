# Ponte MCP do Open Design

Liga o MCP do Open Design (só stdio, sem HTTP) aos agentes da equipe, por SSH.
Montada em 15/10/2026 para o OpenClaw do Nathã; desde 09/12/2026 também para os
OpenBots do Nathã e do Victor Hugo, cada um preso ao próprio Open Design.

| Arquivo | Onde roda | O que faz |
| --- | --- | --- |
| `od-mcp` | VPS do Easypanel, `/usr/local/bin/od-mcp` (root, 755) | Abre o MCP oficial dentro do contêiner da instância. Sem argumento: Open Design do Nathã sem filtro (OpenClaw). `natha` / `victor`: com o filtro. |
| `od-mcp-filtro.py` | VPS do Easypanel, `/usr/local/lib/od-mcp-filtro.py` (root, 755) | Tira as ferramentas de apagar e de geração automática e troca `127.0.0.1:7456` pelo endereço público. |
| `open-design-mcp.sh` | Dentro de cada OpenBot, `/data/.ssh/open-design-mcp.sh` (openbot, 700) | O comando SSH que o app do OpenBot roda como servidor MCP. |

## Montagem na VPS do Easypanel

- Usuário `odmcp` com a senha travada e **fora** do grupo docker.
- `/etc/sudoers.d/odmcp` (440), validado com `visudo -cf` antes de instalar:

  ```
  odmcp ALL=(root) NOPASSWD: /usr/local/bin/od-mcp "", /usr/local/bin/od-mcp natha, /usr/local/bin/od-mcp victor
  ```

- `/home/odmcp/.ssh/authorized_keys` tem uma linha por cliente. A instância vem do
  comando forçado da própria chave, e `restrict` bloqueia terminal e túnel:

  ```
  from="187.77.51.109",restrict,command="sudo -n /usr/local/bin/od-mcp" ssh-ed25519 <chave> openclaw-xqxb-opendesign
  from="187.77.51.109",restrict,command="sudo -n /usr/local/bin/od-mcp natha" ssh-ed25519 <chave> openbot-natha-opendesign
  from="187.77.51.109",restrict,command="sudo -n /usr/local/bin/od-mcp victor" ssh-ed25519 <chave> openbot-victor-hugo-opendesign
  ```

  `187.77.51.109` é o servidor dos OpenClaws, que é a saída de rede dos OpenClaws e dos OpenBots.

## Montagem em cada OpenBot

Tudo dentro de `/data/.ssh/` do contêiner (`openbot-<pessoa>-openbot-1`), como o
usuário `openbot`:

1. `ssh-keygen -t ed25519 -N "" -f /data/.ssh/open-design -C openbot-<pessoa>-opendesign`.
   A chave pública vai para o `authorized_keys` acima, com a instância da pessoa.
2. `known_hosts_open_design` com a chave de host da VPS:
   `187.77.235.227 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBc+Uv6W59LdXygwQXtFOFbeHT5wC9MVBXxOYXZfMqwQ`.
3. `open-design-mcp.sh` deste diretório, com `chmod 700`.
4. No app, na conta da pessoa: **Marketplace > Apps > Add MCP server**. Nome
   `open-design`, programa `/data/.ssh/open-design-mcp.sh`, sem argumentos. Liberar
   para os agentes. O OpenBot passa os MCP aos agentes com `--strict-mcp-config`, então
   MCP escrito à mão no `.claude.json` não vale.

## Instância nova

Para uma instância nova, por exemplo outra pessoa com Open Design próprio:
- acrescentar a linha no `case` do `od-mcp`, com o serviço Swarm e o endereço público;
- acrescentar o argumento no sudoers;
- gerar a chave no OpenBot da pessoa e autorizá-la com o argumento novo.

## Teste

De dentro do OpenBot, mande ao `open-design-mcp.sh`, uma linha por mensagem:
- `initialize`;
- `tools/list`, que deve voltar com **14** ferramentas, sem `delete_*` e sem `start_run`;
- `tools/call` de `list_projects`, que deve devolver só os projetos da pessoa.

Pelo OpenClaw do Nathã, `openclaw mcp probe open-design` também dá 14: ali o corte é feito pelo `toolFilter` do próprio OpenClaw.
