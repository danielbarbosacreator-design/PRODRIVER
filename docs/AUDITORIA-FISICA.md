# Auditoria da física — antes do Vehicle Engine 2.0

Base: `src/vehicle/vehicle.ts` (v1). Medições do Audi (SUV V8, teste) em 10/12/2026: 0–100 em 4,16 s; 100–0 em 40,1 m; toque de 80 ms desvia 0,2–0,4 m; 0,83–0,95 g lateral; rolagem 1,7°.

| Sistema | Situação v1 | Comportamento artificial / limitação | Ação 2.0 |
|---|---|---|---|
| Motor | Curva de torque × acelerador | RPM "persegue" um alvo a 14.000 rpm/s fixos (sem inércia); sem perdas mecânicas; sem turbo; freio motor constante | Inércia do motor, perdas por atrito/bombeamento, turbo com pressão e atraso, potência calculada |
| Acelerador/freio | Rampa fixa no teclado | Mesma resposta em qualquer situação | Resposta configurável e por modo (curva de pedal + atraso) |
| Rodas | Sem estado de rotação | Força longitudinal = torque/raio limitada pelo atrito; patinação "inventada" (heurística); RPM não vem da roda | Velocidade angular por roda, deslizamento longitudinal real, motor acoplado às rodas pela relação de marcha |
| Transmissão | Auto, 1..n + ré | Sem neutro, sem manual, sem kickdown explícito, sem queda de RPM física | Auto/manual, N, kickdown, corte de torque e sincronização de RPM na troca, conversor de torque na arrancada |
| Diferencial | Torque igual por roda | AWD sem divisão dianteira/traseira | Diferencial aberto por eixo + divisão central configurável (ex.: 40:60) |
| Freios | Força limitada ao atrito | Sem ABS: frear forte "trava" e tira a direção | ABS por roda (modulação), distribuição, freio de mão travando rodas traseiras |
| Pneus | Curva lateral + círculo de atrito | Longitudinal sem curva de deslizamento; sem sensibilidade à carga | Deslizamento combinado (longitudinal + lateral normalizados), perda de aderência com carga |
| Controles eletrônicos | ESC/TCS simples | TCS baseado na heurística de patinação | TCS por deslizamento real da roda; ESC/TCS/ABS por modo |
| Suspensão | Raycast, mola/amortecedor, barras | Correta; SUV rola pouco (1,7°) | Recalibrar: SUV com mais rolagem que esportivo |
| Áudio | Síntese temporária | Sem turbo, sem lombada, troca de marcha pouco audível | Turbo (assobio/alívio), batida de lombada, queda de giro audível; amostras reais continuam pendentes (exigem download com login) |
| Câmera | Mola + FOV | Sem inclinação em curva, sem vibração de lombada | Inclinação sutil e vibração vinda da suspensão |
| Terreno | Meio-fio 12 cm, colinas | Sem lombadas nem rampas | Pista de testes com lombadas, rampa, slalom, curvas, grama e estacionamento; lombadas em ruas locais |
| Telemetria | F3 básico | Sem torque/potência/força nas rodas/curso/deslizamento | Painel completo |

Escala: carro 5,0 m (real 5,0 m), faixas de 3,5 m, quadras de ~70 m — coerentes.
