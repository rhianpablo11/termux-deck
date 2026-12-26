# Termux Deck — Worker Externo (PC / GPU Auxiliar)

Use a CPU/GPU de qualquer computador (WSL, Linux, macOS ou Windows) para acelerar o upscaling de vídeo do **Termux Deck** mantendo **todos os arquivos finais exclusivamente no servidor**.

## Instalação rápida (1 comando)

### WSL / Linux / macOS
```bash
chmod +x worker/deck-worker
./worker/deck-worker setup
```
Isso cria o ambiente virtual em `worker/.venv`, instala as dependências de IA e disponibiliza o comando global **`deck-worker`** em `~/.local/bin/deck-worker`.

### Windows (PowerShell)
```powershell
.\worker\deck-worker.ps1 setup
```

> **Dica (notebooks Windows com Intel + GPU dedicada):** rodar diretamente no Windows costuma habilitar **Intel QuickSync (`h264_qsv`/`hevc_qsv`)** + **Vulkan na GPU dedicada** com máxima velocidade.

---

## Como configurar e ligar/desligar

1. No painel web, acesse **Sistema → Configurações Avançadas → Workers Externos**.
2. Crie um worker (ex.: `Meu PC`) e copie o comando pronto exibido (com o token mostrado **uma única vez**).

### WSL / Linux / macOS
```bash
deck-worker configure --server http://<IP-DO-SERVIDOR>:8000 --token tdw_SEU_TOKEN
deck-worker start      # liga em segundo plano
deck-worker status     # mostra PID, RAM e últimas linhas
deck-worker logs -f    # acompanha ao vivo
deck-worker toggle     # alterna ON/OFF com 1 comando
deck-worker stop       # desliga e apaga rastros/logs temporários
deck-worker test       # testa CPU/GPU/encoders sem conectar ao servidor
```

### Windows (PowerShell)
```powershell
.\worker\deck-worker.ps1 configure -Server http://<IP-DO-SERVIDOR>:8000 -Token tdw_SEU_TOKEN
.\worker\deck-worker.ps1 start
.\worker\deck-worker.ps1 status
.\worker\deck-worker.ps1 toggle
.\worker\deck-worker.ps1 stop
```

### Controle remoto pelo celular (1 toque)
Mesmo com o `deck-worker` rodando no PC, você pode clicar em **Ativo / Pausado** em **Sistema → Workers Externos** direto pelo celular:
- **Pausado:** o PC continua online em *standby* (0% CPU/GPU) e não pega novos vídeos.
- **Ativo:** volta a receber e acelerar os jobs da fila automaticamente.

---

## Segurança e Zero-Rastro
- Token Bearer dedicado (`tdw_...`) salvo em `~/.termux-deck-worker/config.json` com permissão `600` (apenas o hash SHA-256 fica no servidor).
- No Linux/WSL, prioriza `/dev/shm` (RAM) quando há espaço livre; ao terminar, cancelar ou executar `deck-worker stop`, sobrescreve arquivos temporários com zeros (sempre obrigatório no **Cofre**) e remove pasta temporária e log efêmero.
- Vídeos do **Cofre** têm o nome mascarado (`vault-<id>`) — o PC nunca vê nome ou caminho real.
