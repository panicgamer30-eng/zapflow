# Implantação em servidor na nuvem

Um servidor só, várias clínicas. Cada clínica roda numa **instância separada**, com seu próprio
banco, arquivos, WhatsApp e login. As clínicas não enxergam os dados umas das outras. O Caddy
recebe os acessos, emite o certificado HTTPS de cada domínio (Let's Encrypt) e direciona para a
instância certa.

```
internet ──► Caddy (80/443, HTTPS automático)
               ├── crm.clinica-a.com.br ──► zf-clinica-a  (deploy/clinicas/clinica-a/)
               └── crm.clinica-b.com.br ──► zf-clinica-b  (deploy/clinicas/clinica-b/)
```

## 1. Contratar o servidor

- Ubuntu 24.04, com pelo menos **2 GB de RAM** e 40 GB de disco.
- Cada clínica usa por volta de 60 MB de RAM parada (medido em teste); conte com picos maiores
  quando houver IA, áudio e muitas conversas. Limite por instância: 768 MB.
- Para cada clínica, crie no DNS um registro **A** do domínio (ex.: `crm.clinicacapilar.com.br`)
  apontando para o IP do servidor, antes de cadastrá-la.

## 2. Preparar o servidor (uma vez)

Acesse por SSH como root:

```bash
git clone -b mobile-clinica https://github.com/panicgamer30-eng/zapflow.git /opt/closrflow
cd /opt/closrflow/deploy
ACME_EMAIL=seu-email@seudominio.com.br ./instalar-servidor.sh
```

Instala Docker e firewall (libera só SSH, 80 e 443), liga atualizações de segurança automáticas,
agenda o backup diário às 03:17 e constrói a imagem do ClosrFlow.

## 3. Cadastrar uma clínica

```bash
./nova-clinica.sh capilar-centro crm.clinicacapilar.com.br dona@clinicacapilar.com.br "Nome da Responsável"
```

O script sobe a instância, obtém o HTTPS e **já cria a conta de administrador** com uma senha
provisória, mostrada só no terminal. Isso evita que outra pessoa abra o endereço primeiro e crie a
conta. Entregue a senha à clínica por um canal seguro: no primeiro acesso o sistema obriga a criar
uma senha própria. Se `SUPORTE_EMAIL` estiver no `deploy/.env`, ele também cria o seu login de suporte.

As instalações de clientes começam **sem dados de exemplo** (`CLOSRFLOW_SEM_EXEMPLOS=1`).

## Perfis de usuário

Cada clínica tem três perfis. As regras valem no servidor: um perfil não acessa a área bloqueada
nem chamando a API diretamente.

| Perfil | Vê | Não vê |
|---|---|---|
| **Administrador da clínica** | Tudo, inclusive financeiro, usuários, chaves de API e token MCP | — |
| **Recepção** | Conversas, pacientes, funil, agenda, propostas e catálogo | Financeiro, rastreamento, configurações, usuários |
| **Suporte técnico** (você) | Configurações, conexões, agentes, fluxograma | Conversas, pacientes, agenda, propostas, financeiro, usuários, chaves de API e token MCP |

- O administrador cria e desativa pessoas em **Usuários**. Cada pessoa recebe uma senha
  provisória, mostrada uma vez, e o sistema obriga a criar uma senha própria no primeiro acesso.
- **Acesso temporário do suporte:** se você precisar investigar um atendimento, o administrador
  libera os dados de pacientes por 1 a 72 horas, em Usuários. O acesso termina sozinho, aparece
  numa faixa no topo para os dois lados e fica no histórico. Mesmo liberado, o suporte não vê o
  financeiro.
- O histórico de acessos (logins, criação e desativação de usuários, redefinições de senha,
  liberação do suporte) fica em Usuários, só para o administrador.

Pelo servidor:

```bash
./usuario.sh capilar-centro listar
./usuario.sh capilar-centro redefinir dona@clinicacapilar.com.br     # a clínica esqueceu a senha
./usuario.sh capilar-centro criar recepcao recepcao@clinica.com.br "Nome"
```

Com `SUPORTE_EMAIL` (e `SUPORTE_NOME`) no `deploy/.env`, o `./nova-clinica.sh` já cria o seu
login de suporte em cada clínica nova.

> Limite conhecido: o suporte pode editar agentes e ferramentas de IA. Um prompt ou ferramenta mal
> configurados podem fazer a IA repassar conteúdo de conversas. Trate essa configuração com o mesmo
> cuidado de quem tem acesso aos dados.

## Painel do revendedor

Mostra todas as clínicas numa tela só: se cada uma está no ar, se o WhatsApp está conectado,
mensagens, conversas, áudios transcritos, chamadas e custo de IA, custo estimado de transcrição,
funil, último backup e último acesso da clínica, com alertas no topo.

```bash
./painel.sh painel.seudominio.com.br suporte
```

Crie antes o registro DNS do domínio do painel. O script mostra a senha uma única vez.

- **Sem dados de pacientes:** cada clínica entrega ao painel só números agregados (rota
  `/api/suporte/resumo`). Nenhum nome, telefone ou conversa sai da instância.
- **Só pela rede interna:** o painel lê as clínicas por dentro do servidor, com um token
  guardado em `deploy/.env`. Pela internet essa rota não existe, nem com o token.
- **Protegido por usuário e senha** (o Caddy guarda só o hash). Para trocar a senha, rode
  `./painel.sh` de novo.
- **Alertas:** instância fora do ar, WhatsApp desconectado, backup com mais de 30 h,
  transcrição ou IA falhando, consumo acima do limite, memória alta, muitos logins errados e
  clínica que não entra no sistema.
- **Custos:** o custo de IA vem do registro de consumo de cada clínica. O de transcrição é
  **estimado** pelos minutos de áudio e pelo preço de tabela do provedor (Groq, OpenAI,
  ElevenLabs, Deepgram), convertido pelo dólar de `PAINEL_DOLAR`. Confira os preços no site do
  provedor; para mudar, defina no `deploy/.env`:

  | Variável | Padrão | Para quê |
  |---|---|---|
  | `PAINEL_LIMITE_IA_BRL` | `100` | Alerta quando uma clínica passa deste custo no período |
  | `PAINEL_DOLAR` | `5.5` | Cotação usada para converter o custo de transcrição |
  | `PAINEL_PRECOS_JSON` | — | Preço por minuto em dólar, ex.: `{"groq":0.0007}` |

  Depois de mudar, rode `./gerar.sh`.

### Avisos no seu WhatsApp e e-mail

O painel verifica as clínicas sozinho a cada 5 minutos e avisa você:

- quando um problema **crítico** (clínica fora do ar, WhatsApp desconectado) ou **de atenção**
  (backup atrasado, transcrição ou IA falhando nas últimas 24 h, consumo acima do limite, memória
  alta, muitos logins errados) aparece em **duas verificações seguidas**, para não disparar numa
  reinicialização rápida;
- de novo a cada 12 h enquanto o problema continuar;
- quando o problema é resolvido;
- opcionalmente, com um resumo diário.

Enquanto uma clínica está fora do ar, os outros avisos dela ficam em espera, em vez de virarem
um "resolvido". As mensagens citam só a clínica e o problema, nunca dados de pacientes.

```bash
./alertas.sh email        # Resend ou Brevo (planos gratuitos)
./alertas.sh whatsapp     # CallMeBot: grátis, no seu próprio número
./alertas.sh telegram     # bot do Telegram
./alertas.sh webhook      # n8n, Zapier, Make, Evolution API…
./alertas.sh resumo 8     # resumo diário às 8 h (Brasília); "resumo off" desliga
./alertas.sh testar       # manda um aviso de teste por todos os canais
./alertas.sh status
```

As chaves são digitadas sem aparecer na tela e ficam só em `deploy/.env`. O painel também tem um
botão **Enviar aviso de teste** e mostra os últimos envios, com o resultado de cada canal.

- **WhatsApp pelo CallMeBot:** gratuito e para uso pessoal, mas não oficial e sem garantia de
  entrega. Para avisos que não podem falhar, use também o e-mail ou o Telegram.
- **E-mail:** o Resend e o Brevo exigem verificar o domínio do remetente antes de enviar.

| Variável | Padrão | Para quê |
|---|---|---|
| `PAINEL_ALERTA_SEG` | `300` | Intervalo entre verificações, em segundos |
| `PAINEL_REPETIR_HORAS` | `12` | De quanto em quanto tempo repetir um problema não resolvido |
| `PAINEL_RESUMO_HORA` | — | Hora do resumo diário (0 a 23, Brasília) |

## Backup e restauração

- `./backup.sh` copia, de cada clínica, o banco (cópia consistente, sem parar o sistema), áudios,
  mídias, sessão do WhatsApp e a chave de criptografia. Guarda 14 dias em `deploy/backups/`.
- **Copie os backups para fora do servidor** (outro provedor, um bucket ou seu computador). Se o
  servidor for perdido, o backup dentro dele vai junto.
- Os backups contêm dados de saúde e chaves: trate como confidenciais.
- Para restaurar: `./restaurar.sh capilar-centro backups/capilar-centro/<arquivo>.tar.gz`.
  A versão anterior fica guardada ao lado, com o sufixo `.antes-da-restauracao-…`.

## Atualizar o sistema

```bash
./atualizar.sh
```

Faz backup, baixa o código do fork, reconstrói a imagem e reinicia todas as clínicas.

## Comandos úteis

| Para | Comando |
|---|---|
| Ver o estado de todas | `docker compose ps` |
| Ver o log de uma clínica | `docker compose logs -f --tail 100 zf-capilar-centro` |
| Reiniciar uma clínica | `docker compose restart zf-capilar-centro` |
| Uso de memória | `docker stats --no-stream` |

## Arquivos

| Arquivo | O que faz |
|---|---|
| `clinicas.conf` | Lista de clínicas (identificador e domínio). Fica só no servidor. |
| `gerar.sh` | Gera `docker-compose.yml` e `Caddyfile` a partir da lista e sobe tudo. |
| `nova-clinica.sh` | Cadastra clínica, sobe e cria a conta de administrador. |
| `backup.sh` / `restaurar.sh` | Backup diário e restauração. |
| `atualizar.sh` | Atualiza o código de todas as clínicas. |
| `painel.sh` / `painel/` | Liga o painel do revendedor e o código dele. |
| `usuario.sh` | Lista, cria e redefine senhas de usuários de uma clínica. |
| `alertas.sh` | Configura e testa os avisos por e-mail, WhatsApp, Telegram ou webhook. |
| `.env` | Segredos do servidor (token interno e senha do painel). Fica só no servidor. |
| `instalar-servidor.sh` | Preparação inicial do Ubuntu. |

## Segurança do servidor

- **Cada clínica numa rede própria:** uma instância não enxerga a outra. Só o Caddy e o painel participam de todas as redes.
- **Painel só responde ao Caddy:** além do usuário e senha, o Caddy envia uma chave interna (`PAINEL_CHAVE`, gerada no `deploy/.env`). Uma clínica que tente ler o painel pela rede interna recebe "acesso negado".
- **Webhook de mensagens com chave:** o endereço `/api/whatsapp/webhook` só aceita mensagens com a chave secreta da instalação (`?token=`) ou com a assinatura válida da Meta (App Secret). O endereço certo, com a chave, aparece em **Configurações → Conexões → WhatsApp**.
- **MCP fechado por padrão:** o endereço `/mcp` (assistentes de IA externos com acesso total) responde 404 pela internet. Para liberar numa instalação, ponha `MCP_PUBLICO=1` no `deploy/.env` e rode `./gerar.sh`.
- **Conta de administrador só pelo servidor:** `/api/auth/setup` responde 404 pela internet. A conta é criada pelo `./nova-clinica.sh`, por dentro do servidor, então ninguém consegue "chegar primeiro" no endereço novo.
- **Token do painel diferente em cada clínica:** derivado do `SUPORTE_TOKEN` mestre. Uma instância comprometida não descobre o token das outras.
- **Arquivos só para o root:** `Caddyfile`, `docker-compose.yml`, `.env` e as pastas `clinicas/` ficam com permissão 600/700.
- **Restauração conferida:** `./restaurar.sh` só aceita backup de `backups/<a mesma clínica>/` e recusa arquivos com caminhos ou tipos estranhos. O `./nova-clinica.sh` recusa um identificador cuja pasta já exista (dados de clínica antiga não vão para a nova).
- **Sem acesso à rede interna a partir do sistema:** ferramentas personalizadas, auditoria de site e leitura de páginas pela Consulta só alcançam endereços públicos. Para uma integração local de propósito (por exemplo, n8n no mesmo servidor), defina `CLOSRFLOW_PERMITIR_REDE_INTERNA=1` no ambiente da instância.

## Responsabilidades (LGPD)

Hospedando as clínicas, você atua como **operador** dos dados pessoais e de saúde dos pacientes;
cada clínica é a **controladora**. Formalize isso em contrato com cada clínica (o que você guarda,
onde, por quanto tempo, quem acessa e o que acontece ao fim do contrato), mantenha o servidor
atualizado e os backups protegidos.
