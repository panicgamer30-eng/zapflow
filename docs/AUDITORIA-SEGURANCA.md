# Auditoria de segurança — ClosrFlow

Data: 02/12/2026 · Código auditado: branch `mobile-clinica`, commit `ca0d3e7`
Método: skill `security-audit` (Cloudflare), perfil **rápido**: cinco frentes de análise do código
(login e perfis, rotas públicas e arquivos, IA e ferramentas, implantação e painel, navegador),
cada achado confirmado com teste local antes da correção. Nenhum teste foi feito contra servidores reais.

> É uma auditoria parcial: uma passada por frente, sem uma segunda revisão independente de cada achado.
> Não garante que não existam outras falhas.

## Corrigido

| # | Gravidade | Falha | Correção |
|---|---|---|---|
| 1 | **Crítica** | Escrever `/API/...` com maiúsculas pulava o login. Sem senha, qualquer pessoa lia o token MCP, criava chave de API e acessava pacientes, usuários e arquivos. Reproduzido localmente. | A trava de login compara o caminho em minúsculas, e o servidor passou a diferenciar maiúsculas nas rotas. |
| 2 | Alta | Um perfil Recepção podia salvar HTML com código numa proposta ou num modelo de documento; o código rodava quando o administrador abria o documento, com a sessão dele. Textos de proposta gerados pela IA a partir de mensagens de pacientes seguiam o mesmo caminho. | Todo HTML de proposta e modelo passa por um filtro antes da tela e da impressão (remove scripts, eventos e links `javascript:`). A política de segurança do navegador não permite mais scripts embutidos. |
| 3 | Alta | A trava contra acesso à rede interna aceitava IPv6 em formatos como `[::ffff:127.0.0.1]`, NAT64 e 6to4. Também havia a brecha de DNS rebinding (o nome resolve para um IP público na checagem e para um IP interno na conexão). Isso valia até para links enviados por pacientes, que o sistema abre para auditar o site. | Classificação completa de IPv6. A conexão usa o mesmo IP que foi checado. Chaves de API não seguem redirecionamento para outro site. |
| 4 | Alta (implantação) | Entre subir uma clínica nova e criar a conta (até 2 min), alguém pela internet podia criar o administrador primeiro. | O Caddy bloqueia `/api/auth/setup`; a conta é criada só por dentro do servidor. |
| 5 | Média | Recepção via o resultado financeiro completo pela rota de indicadores. | A rota aplica o mesmo corte por perfil do painel principal. |
| 6 | Média | O limite de tentativas de login usava o IP informado pelo próprio visitante. Trocando esse valor, dava para testar senhas sem limite. | O IP vem só do proxy confiável, e há um limite extra por conta (10 tentativas em 15 min). |
| 7 | Média | Uma clínica comprometida podia mostrar código no painel do revendedor por um campo não escapado. | O campo foi escapado. O script do painel foi para um arquivo próprio, com política que bloqueia scripts embutidos. |
| 8 | Média | O mesmo token de suporte em todas as clínicas. | Cada clínica tem um token próprio, derivado do mestre. |
| 9 | Média | Reusar o identificador de uma clínica removida publicava os dados antigos no domínio novo. A restauração aceitava backup de outra clínica. | O `nova-clinica.sh` recusa uma pasta existente e valida os dados antes de gravar. O `restaurar.sh` só aceita backup da própria clínica e recusa arquivos suspeitos. |
| 10 | Baixa | A troca obrigatória da senha provisória era só visual. | Com a senha provisória, o servidor só libera a troca de senha. |
| 11 | Baixa | Banco, `Caddyfile` (com a chave do painel) e temporários de `.env` ficavam legíveis por outros usuários do servidor. | Permissões 600/700 e `umask 077` nos scripts. |
| 12 | Baixa | O coletor público de rastreamento aceitava até 10 MB e textos sem limite. O redirecionador `/r/` não tinha limite de acessos. | Corpo de até 16 KB, textos cortados e 60 cliques por minuto por IP. |
| 13 | Baixa | Liberação de acesso entre origens (CORS) para qualquer `localhost` ou IP de rede local, mesmo em domínio público. | Só vale quando o próprio sistema é acessado por endereço local. |
| 14 | Baixa | Tokens do MCP e da verificação da Meta comparados de forma sujeita a medição de tempo. | Comparação em tempo constante; a resposta da Meta volta como texto puro. |

## Pendente (decisão sua)

- **O perfil Suporte pode trocar integrações** (Google Agenda, provedor de IA, WhatsApp). Com isso, poderia desviar dados de pacientes para uma conta própria, mesmo sem o acesso temporário. Isso foi deixado assim porque configurar conexões é a função do suporte. Se quiser, essas trocas passam a exigir o administrador ou o acesso temporário liberado.
- **O rastreamento público (`/t/collect`) cria contatos** e liga visitas a contatos existentes pelo telefone ou e-mail informado. É o comportamento do produto, mas alguém pode criar leads falsos. A opção é exigir um evento assinado.
- **Instalação local sem domínio:** antes da primeira conta, quem estiver na mesma rede pode abrir o endereço e criar o administrador. No servidor em nuvem isso já está bloqueado (item 4).
- **Backups fora do servidor:** criptografe-os, porque contêm dados de saúde e as chaves.
- **Atualizações:** as imagens `caddy:2` e `node:22` não têm versão fixa. O `atualizar.sh` confia no que estiver no fork.

## Testes

- Perfis e permissões: todos passaram, incluindo os novos (senha provisória, financeiro, `/API/` em maiúsculas).
- Segurança: 22 verificações passaram (webhook, rede interna com IPv6 e DNS rebinding simulado, cabeçalhos, coletor e verificação da Meta).
- Navegador: o app carrega sem erros de política. Nenhum dos 5 ataques de HTML executou. A impressão funciona sem script embutido.
