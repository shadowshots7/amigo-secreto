# Amigo Secreto

https://amigo.dbrandao.me — salas de amigo secreto: o organizador cria a sala, a turma entra pelo link só com o nome, o organizador sorteia e cada um vê no próprio celular quem tirou.

## Código
- `server/server.js` — Node 24 sem dependências (`node:sqlite`). API JSON + arquivos estáticos.
- `public/` — página única (HTML/CSS/JS), visual do dbrandao.me (Geist servida localmente).
- `deploy/` — `instalar.sh` (Node oficial conferido por SHA-256, usuário `amigo`, systemd endurecido), `amigo-secreto.service`, `backup.sh`.

## Regras
- Sorteio por Sattolo (ciclo único): ninguém tira a si mesmo.
- Tokens de 192 bits guardados só como SHA-256; a API pública nunca expõe quem tirou quem — cada um só vê o próprio resultado com o próprio token.
- Organizador (token admin) remove pessoas e sorteia; depois do sorteio ninguém mais entra.
- Link pessoal (`/s/CODIGO#t=…`) para abrir em outro aparelho.
- Limite por IP (`cf-connecting-ip`), corpo ≤ 4 KB, nome ≤ 40, sala ≤ 100 pessoas, salas apagadas após 90 dias.

## Rodar local
    PORT=8099 DB_PATH=./dados/amigo.db node server/server.js

## Hospedar o seu
O `deploy/` tem um exemplo para uma VM Ubuntu 24.04: `instalar.sh` baixa o Node oficial conferindo o SHA-256, cria o usuário `amigo`, instala o serviço systemd endurecido (`amigo-secreto.service`, em `127.0.0.1:8080`) e o backup diário (`backup.sh`). Exponha com o proxy ou túnel que preferir; o limite por IP lê `cf-connecting-ip` (Cloudflare).

## Licença
[PolyForm Noncommercial 1.0.0](LICENSE.md): pode usar, estudar, modificar e hospedar à vontade, **desde que não seja para ganhar dinheiro**. Uso comercial só com autorização.

As fontes Geist e Geist Mono (em `public/`) são da Vercel, sob a SIL Open Font License 1.1 (`LICENSE-fontes-Geist.txt`).

Required Notice: Copyright (c) 2026 Daniel Brandão (https://dbrandao.me)
