# PRO DRIVE — City Life Simulator

Projeto experimental de simulação automotiva em mundo aberto, **independente do Pro Creator** (sem banco, sem credenciais, sem serviços pagos). Fase atual: **Fase 1 — Cidade e dirigibilidade**.

## Rodar localmente

```bash
npm install
npm run assets   # baixa somente recursos CC0 (Kenney + Poly Haven) e gera public/assets/manifest.json + ASSETS.md
npm run dev      # http://localhost:5173
```

Requisitos: Node 18+ e `unzip`. Os assets baixados não vão para o Git (ver `.gitignore`); o manifesto registra procedência e licença de cada item.

## Stack (e por quê)

| Camada | Escolha | Motivo |
|---|---|---|
| Render | Three.js (WebGL 2) | Maduro, leve, suporte a PBR/HDRI/instancing. WebGPU fica para quando houver ganho medido. |
| Física | Rapier (`@dimforge/rapier3d-compat`) | Colisões, CCD e raycasts rápidos em WASM. A dinâmica do veículo é própria (ver abaixo). |
| Build | Vite + TypeScript | Dev server rápido, tipagem estrita. |
| UI | DOM + CSS puros | HUD atualizado por quadro sem custo de reconciliação. **React não foi usado na Fase 1** (sem ganho real aqui); entra se o celular virtual da Fase 2 justificar. |
| Persistência | IndexedDB atrás de `StorageAdapter` | Troca futura por um Supabase exclusivo sem mexer no jogo. |

## Arquitetura (`src/`)

- `core/` — configurações e presets gráficos, loop de **timestep fixo (120 Hz)** com renderização interpolada, entrada (teclado + gamepad básico).
- `physics/` — wrapper do Rapier, grupos de colisão, superfícies (asfalto, concreto, grama, terra, cascalho, molhado).
- `vehicle/` — `spec.ts` (dados do carro), `vehicle.ts` (dinâmica), `carVisual.ts` (rig visual GLB: rodas independentes, luzes, placas Mercosul fictícias).
- `world/` — `layout.ts` (fonte única: ruas, quadras, superfícies, rede viária, POIs), `ground.ts` (asfalto, calçadas com meio-fio, sinalização horizontal, terreno com colinas), `city.ts` (casas, prédios, praça, posto, mercado, oficina, concessionária, estacionamento, postes, árvores, semáforos, placas), `signs.ts` (atlas único de placas em português), `batcher.ts` (instanced rendering).
- `traffic/` — `roadGraph.ts` (rede de faixas + A*, reutilizável pelo GPS), `traffic.ts` (NPCs com IDM, semáforos, reserva de cruzamento, carros estacionados empurráveis).
- `camera/`, `audio/`, `render/`, `ui/`, `persistence/`.

### Dinâmica do veículo (simcade)

- Suspensão por raycast por roda: mola + amortecedor (compressão/retorno), batente, barras estabilizadoras. Transferência de peso, mergulho na frenagem, agachamento na aceleração e rolagem **emergem** das forças — não há animação falsa.
- Pneus: curva normalizada de deriva (pico ~8°, queda para deslizamento), círculo de atrito combinando força longitudinal/lateral, carga por roda, aderência por superfície, roda traseira travada no freio de mão.
- Motor/transmissão: curva de torque, câmbio automático de 5 marchas com corte de torque na troca, ré, freio motor, limitador de giro, tração dianteira.
- Direção progressiva: resposta imediata pequena + rampa dependente da velocidade, retorno ao centro, Ackermann, limite de esterço por velocidade, assistência que mantém a deriva dianteira perto do pico, ajuda de contra-esterço, ESC por frenagem seletiva e TCS — **todos calibráveis em Pausa > Calibração**.
- O carro muda de direção pelas forças dos pneus; a rotação da carroceria nunca é setada diretamente.

## Controles

W acelerar · S frear/ré · A/D direção · Espaço freio de mão · C câmera · L faróis · H buzina · M mapa · R reposicionar · Esc pausa · F3 telemetria (FPS, draw calls, memória, cargas, derivas).

## Estado honesto da Fase 1

- **Modelos:** Kenney (CC0) — estética low-poly estilizada com materiais PBR e HDRI. Não é semi-realista; trocar por modelos realistas exige baixar manualmente (ex.: Sketchfab CC-BY exige login).
- **Casas:** geradas proceduralmente no padrão brasileiro (reboco colorido, telhado cerâmico de 4 águas, muro e portão), porque os kits disponíveis têm cara de subúrbio americano.
- **Áudio do motor:** síntese **temporária** até existirem gravações licenciadas. Para usar gravações reais, coloque-as em `public/assets/audio/engine/4cil/` com um `profile.json` (ver abaixo).
- **Trânsito:** NPCs cinemáticos (não são empurrados pelo jogador); conversões à esquerda em semáforo podem se sobrepor a veículos no sentido oposto.
- **Primeira pessoa:** indisponível (modelo sem interior).

### Perfil de áudio com gravações

`public/assets/audio/engine/4cil/profile.json`:

```json
{ "samples": [
  { "file": "idle.ogg", "rpm": 900, "load": "off" },
  { "file": "low_on.ogg", "rpm": 2000, "load": "on" },
  { "file": "mid_on.ogg", "rpm": 3800, "load": "on" },
  { "file": "high_on.ogg", "rpm": 5600, "load": "on" },
  { "file": "mid_off.ogg", "rpm": 3500, "load": "off" }
] }
```

Cada arquivo deve ser um loop de RPM constante. Registre a licença (CC0/CC-BY) e o autor em `ASSETS.md`.

## Regras do projeto

Sem Supabase, sem pagamentos reais, sem publicação em produção sem autorização. Progresso salvo apenas no navegador (exportar/importar/reiniciar em Pausa > Progresso).
