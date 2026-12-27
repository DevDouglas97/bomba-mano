# Bomba Mano 💣

Jogo multiplayer de arena em tempo real, no estilo clássico de plantar bombas e destruir blocos, feito para jogar com os amigos direto no celular — sem instalar nada.

🎮 **Jogue agora:** https://bomba-mano.onrender.com
*(no plano gratuito o servidor dorme após 15 minutos sem uso; a primeira visita pode levar ~1 minuto para acordar)*

<p align="center">
  <img src="docs/capa-bomba-mano.jpeg" alt="Capa do Bomba Mano: arena pixel art com os times Vermelho e Azul" width="320">
</p>

## Como funciona

- **5 × 5** — até 10 jogadores por partida, divididos entre o Time Vermelho e o Time Azul. Dá para começar com 1 jogador de cada lado.
- **Modo solo** — botão "Jogar sozinho" entra direto numa partida você + 9 bots, sem esperar ninguém.
- **Bots completam os times** — ao iniciar, as vagas vazias da sala são preenchidas com bots de nível mediano: calculam o horário de cada explosão (inclusive em cadeia), só plantam com rota de fuga, fogem para uma casa segura e esperam a chama apagar antes de voltar; procuram inimigos, blocos e itens e percebem quando o inimigo está sem fuga — mas pensam com atraso, andam mais devagar que um humano, hesitam e erram às vezes. Dá para desligar no lobby, no botão "Bots completam".
- **Salas com código** — crie uma sala e compartilhe o código de 4 caracteres (ou o link de convite) com os amigos; cada sala é uma partida independente. No lobby você cai automaticamente no time com menos jogadores e pode trocar de time antes de começar.
- **Mapa grande e justo** — arena de 45 × 27 casas gerada a cada partida e espelhada no meio, para nenhum dos times ter vantagem. A metade de cima é grama e a de baixo é areia.
- **Esconderijos** — arbustos na grama e dunas na areia escondem quem está dentro: o inimigo só aparece se um aliado seu estiver colado nele.
- **Power-ups** — blocos destrutíveis podem esconder itens que aumentam a quantidade de bombas, o alcance da explosão ou a velocidade.
- **Explosões em cadeia** — uma bomba atingida pelo fogo de outra explode na hora.
- **Fogo amigo desligado** — a explosão de um aliado não te mata. Mas a sua própria bomba, sim. Cuidado onde planta!
- Vence o time que eliminar todos os jogadores do outro lado.

## Controles

No celular, em modo retrato:

- **Direcional** na tela para mover o personagem.
- **Botão de bomba** para plantar.

No computador:

- **Setas ou WASD** para mover.
- **Espaço** para plantar bomba.
- Sons gerados no próprio navegador (explosão, passos, itens), com botão para silenciar, e vibração ao plantar bomba e ao ser eliminado.

A câmera acompanha o seu personagem e o minimapa no canto mostra a arena inteira e a posição dos jogadores visíveis.

## Tecnologias

O projeto inteiro são dois arquivos:

| Arquivo | O que faz |
| --- | --- |
| `server.js` | Servidor Node.js: serve a página e roda a lógica do jogo (mapa, bombas, colisões, vitória) sincronizando todo mundo via WebSocket |
| `index.html` | Cliente completo em um único arquivo: pixel art desenhada em código no Canvas, sons sintetizados com Web Audio e controles de toque |

A única dependência é o [`ws`](https://www.npmjs.com/package/ws), para o WebSocket. Não há banco de dados: o estado da partida vive na memória do servidor.

## Rodando localmente

Requer Node.js 18 ou mais recente.

```bash
npm install
npm start
```

Depois abra `http://localhost:3000` no navegador. Para jogar com outras pessoas na mesma rede, elas acessam pelo IP da sua máquina, por exemplo `http://192.168.0.10:3000`.

A porta pode ser trocada pela variável de ambiente `PORT`.

Para rodar os testes automatizados (modo solo, preenchimento com bots e comportamento deles em partida):

```bash
npm test
```

## Publicando no Render

O repositório já traz um `render.yaml` pronto. No [Render](https://render.com), crie um **Web Service** a partir deste repositório (ou use **New → Blueprint** para ele ler o `render.yaml`) com:

- **Build command:** `npm install`
- **Start command:** `npm start`

O servidor já escuta na porta que o Render fornece pela variável `PORT`, e o WebSocket funciona no mesmo endereço do site. Depois do deploy, é só compartilhar o link: cada grupo cria sua sala e entra pelo código ou pelo link de convite da sala.

> No plano gratuito do Render, o serviço "dorme" depois de um tempo sem uso e a primeira visita pode demorar alguns segundos para acordar.

## Limitações conhecidas

- **Quem chega no meio da partida espera:** a entrada na sala fecha quando o jogo começa e reabre no fim da partida.
- **Sem cadastro:** o nome é só um apelido da partida, guardado no navegador.
- **Salas são temporárias:** sala vazia é apagada, e se o servidor reiniciar (ou dormir no plano gratuito), as salas e partidas em andamento se perdem — não há persistência.
- Proteção simples contra abuso: no máximo 20 salas abertas ao mesmo tempo.

## Licença

MIT — veja [LICENSE](LICENSE).

---

Desenvolvido por [Douglas](https://www.linkedin.com/in/devdouglas97/)
