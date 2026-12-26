# Termux Deck — Worker Externo (PC / GPU Auxiliar)

Use a CPU/GPU de qualquer computador (Windows, Linux, macOS ou WSL) para acelerar o upscaling de vídeo do **Termux Deck** mantendo **todos os arquivos finais exclusivamente no servidor**.

## Como funciona (Zero-Rastro)
- O worker conecta no servidor apenas usando um **token Bearer dedicado** (`tdw_...`), com permissão mínima (só envia heartbeat, baixa o job atribuído e devolve o vídeo pronto — **não acessa outros arquivos nem configurações**).
- **Arquivos temporários isolados:** no Linux usa `/dev/shm` (RAM) quando há espaço livre; caso contrário cria pasta temporária `tdw_*` (`chmod 700`) e remove tudo no `finally` (inclusive ao pressionar `Ctrl+C`).
- **Limpeza segura (zero-fill):** sempre ativa para vídeos do **Cofre** (ou em todos os jobs com `--secure-wipe`), sobrescrevendo os arquivos temporários antes da remoção. Nenhum nome de arquivo do Cofre é exibido no terminal do PC e nenhum log é salvo em disco.
- **Auto-calibração:** ao iniciar, testa os encoders de hardware disponíveis (`NVENC`, `QuickSync`, `VideoToolbox`, `VAAPI`) e roda um micro-benchmark (~2–4s) para que o painel exiba **estimativas reais lado a lado** (`Servidor` vs `Worker PC`).

## Instalação rápida

### Linux / macOS / WSL
```bash
chmod +x setup-worker.sh
./setup-worker.sh
```

### Windows (PowerShell)
```powershell
.\setup-worker.ps1
```

> **Dica (notebooks Windows com Intel + GPU dedicada):** rodar diretamente no Windows costuma habilitar **Intel QuickSync (`h264_qsv`/`hevc_qsv`)** + **Vulkan na GPU dedicada** com máxima velocidade.

## Uso
1. No painel web, acesse **Sistema → Configurações Avançadas → Workers Externos**.
2. Crie um worker (ex.: `Meu Notebook`) e escolha se ele pode processar vídeos do **Cofre**.
3. Copie o comando exibido (com o token mostrado **uma única vez**) e execute no PC:

```bash
# Linux / macOS / WSL
.venv/bin/python termux_deck_worker.py --server http://<IP-DO-SERVIDOR>:8000 --token tdw_SEU_TOKEN

# Windows
.venv\Scripts\python.exe termux_deck_worker.py --server http://<IP-DO-SERVIDOR>:8000 --token tdw_SEU_TOKEN
```

### Opções úteis
- `--tile 200` — tamanho do bloco de inferência da IA (padrão `200`, seguro para GPUs com 2 GB VRAM; em GPUs 6 GB+ pode usar `400`).
- `--secure-wipe` — força sobrescrita com zeros em todos os jobs (já é obrigatório no Cofre).
- `--self-test` — detecta hardware, encoders e faz o benchmark sem conectar ao servidor.
- `--once` — processa no máximo 1 job e encerra.
