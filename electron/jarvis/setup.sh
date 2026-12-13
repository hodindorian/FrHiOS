#!/bin/sh
# Installe (ou complète) Jarvis, l'assistant vocal, dans ~/.local/share/frhios/jarvis, sans droits root.
# Lancé par Réglages › Jarvis › Installer (electron/jarvis.js), ou à la main :  sh setup.sh
#   sh setup.sh            tout (Python, voix, reconnaissance, IA locale adaptée à la mémoire, mot d'éveil)
#   sh setup.sh --models   seulement l'IA locale (après un ajout de mémoire : un meilleur modèle tient)
# Ne retélécharge pas ce qui est déjà là. Chaque fichier téléchargé est vérifié (empreinte SHA-256).
# Progression : lignes « STEP n total texte », « INFO texte », « ERR texte », « OK ».
set -u
J=${JARVIS_HOME:-$HOME/.local/share/frhios/jarvis}
HERE=$(dirname "$(readlink -f "$0")")
PY=$J/venv/bin/python
TOTAL=7

LLAMA_TAG=b13171
LLAMA_SHA=9dfd06783e12d2d03db426fa77497f380acea847b8b3ce1c24b9d6b11b401e9b
OWW=https://github.com/dscripka/openWakeWord/releases/download/v0.5.1

step() { echo "STEP $1 $TOTAL $2"; }
fail() { echo "ERR $1"; exit 1; }

# get URL SHA256 DESTINATION
get() {
  if [ -f "$3" ] && echo "$2  $3" | sha256sum -c --quiet - >/dev/null 2>&1; then return 0; fi
  mkdir -p "$(dirname "$3")"
  curl -fsSL --retry 3 -o "$3.part" "$1" || { rm -f "$3.part"; fail "téléchargement impossible : $1"; }
  echo "$2  $3.part" | sha256sum -c --quiet - >/dev/null 2>&1 || { rm -f "$3.part"; fail "fichier altéré (empreinte) : $1"; }
  mv "$3.part" "$3"
}

# hf DÉPÔT CHEMIN DESTINATION : fichier Hugging Face, empreinte lue dans l'API du dépôt (ou petit fichier sans)
hf() {
  api="https://huggingface.co/api/models/$1/tree/main"
  [ "$(dirname "$2")" = . ] || api="$api/$(dirname "$2")"
  sha=$(curl -fsS -m 30 "$api" | "$PY" -I -c "
import json, sys
for f in json.load(sys.stdin):
    if f['path'] == sys.argv[1]: print((f.get('lfs') or {}).get('oid', '-'))" "$2")
  [ -n "$sha" ] || fail "fichier introuvable : $1/$2"
  if [ "$sha" = "-" ]; then
    [ -f "$3" ] && return 0
    mkdir -p "$(dirname "$3")"
    curl -fsSL --retry 3 -o "$3.part" "https://huggingface.co/$1/resolve/main/$2" && mv "$3.part" "$3" || fail "téléchargement impossible : $2"
  else
    get "https://huggingface.co/$1/resolve/main/$2" "$sha" "$3"
  fi
}

models() {
  # IA locale adaptée à la mémoire de l'appareil (voir LOCAL_MODELS dans jarvis.py)
  ram=$(awk '/MemTotal/ {printf "%d", $2 / 1048576}' /proc/meminfo)
  if [ "$ram" -ge 28 ]; then
    set -- gemma-4-E4B_q4_0-it.gguf gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf
  elif [ "$ram" -ge 12 ]; then
    set -- gemma-4-E4B_q4_0-it.gguf gemma-4-26B-A4B-it-UD-IQ3_XXS.gguf
  else
    set -- Qwen3-4B-Instruct-2507-Q4_K_M.gguf
  fi
  echo "INFO mémoire : $ram Go → $*"
  for m in "$@"; do
    case $m in
      gemma-4-E4B*) hf google/gemma-4-E4B-it-qat-q4_0-gguf "$m" "$J/models/$m" ;;
      gemma-4-26B*) hf unsloth/gemma-4-26B-A4B-it-GGUF "$m" "$J/models/$m" ;;
      Qwen3-4B*) hf unsloth/Qwen3-4B-Instruct-2507-GGUF "$m" "$J/models/$m" ;;
    esac
  done
  # les modèles plus petits que celui retenu ne servent plus : on garde le plus léger comme secours
  if [ "$ram" -ge 12 ] && [ -f "$J/models/gemma-4-E4B_q4_0-it.gguf" ]; then rm -f "$J/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf"; fi
  if [ "$ram" -ge 28 ] && [ -f "$J/models/gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf" ]; then rm -f "$J/models/gemma-4-26B-A4B-it-UD-IQ3_XXS.gguf"; fi
}

mkdir -p "$J"
command -v python3 >/dev/null || fail "Python 3 manque (paquet python)"
command -v pw-record >/dev/null || fail "PipeWire manque (paquet pipewire)"
command -v pactl >/dev/null || fail "pactl manque (paquet libpulse)"

if [ "${1:-}" = "--models" ]; then
  [ -x "$PY" ] || fail "Jarvis n'est pas installé"
  TOTAL=1; step 1 "IA locale"; models; echo OK; exit 0
fi

step 1 "Python et bibliothèques"
[ -x "$PY" ] || python3 -m venv "$J/venv" || fail "création de l'environnement Python impossible"
"$PY" -m pip install -q --disable-pip-version-check \
  faster-whisper==1.2.1 piper-tts==1.9.1 supertonic==1.3.1 anthropic==2.20.0 websocket-client==1.9.2 \
  scikit-learn==1.10.0 scipy==1.18.1 tqdm requests \
  || fail "installation des bibliothèques Python impossible"
# openWakeWord sans ses dépendances : il réclame tflite-runtime, inutile ici (modèles ONNX)
"$PY" -m pip install -q --disable-pip-version-check --no-deps openwakeword==0.6.0 || fail "installation d'openWakeWord impossible"

step 2 "Mot d'éveil et détection de la parole"
get $OWW/melspectrogram.onnx ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f "$J/wake/melspectrogram.onnx"
get $OWW/embedding_model.onnx 70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f "$J/wake/embedding_model.onnx"
get $OWW/silero_vad.onnx a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28 "$J/wake/silero_vad.onnx"

step 3 "Voix"
for v in upmc tom siwis; do
  hf rhasspy/piper-voices "fr/fr_FR/$v/medium/fr_FR-$v-medium.onnx" "$J/voices/fr_FR-$v-medium.onnx"
  hf rhasspy/piper-voices "fr/fr_FR/$v/medium/fr_FR-$v-medium.onnx.json" "$J/voices/fr_FR-$v-medium.onnx.json"
done
# voix naturelle de Jarvis : Supertonic 3 (Supertone, ONNX ; voix d'homme M1 à M5), via Hugging Face
"$PY" -I -c "
import sys
from supertonic import TTS
TTS(model_dir=sys.argv[1], auto_download=True)" "$J/supertonic" >/dev/null 2>&1 || fail "téléchargement de la voix Supertonic impossible"
# reconnaissance de la personne qui parle : WeSpeaker ResNet34-LM (VoxCeleb, ONNX 26 Mo, CC-BY-4.0)
get https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/main/voxceleb_resnet34_LM.onnx \
  7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068 "$J/speaker/voxceleb_resnet34_LM.onnx"
# voix anglaise aux 904 personnes : seulement pour fabriquer les « Jarvis » d'entraînement
hf rhasspy/piper-voices en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx "$J/voices/en/en_US-libritts_r-medium.onnx"
hf rhasspy/piper-voices en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx.json "$J/voices/en/en_US-libritts_r-medium.onnx.json"

step 4 "Reconnaissance de la parole"
"$PY" -I -c "
import sys
from faster_whisper import WhisperModel
for m in ('base', 'small'):
    WhisperModel(m, device='cpu', compute_type='int8', download_root=sys.argv[1])" "$J/whisper" >/dev/null 2>&1 \
  || fail "téléchargement de Whisper impossible"

step 5 "Moteur d'IA locale (llama.cpp)"
if [ ! -x "$J/llama/llama-server" ] || [ "$(cat "$J/llama/VERSION" 2>/dev/null)" != "$LLAMA_TAG" ]; then
  T=$J/llama.tmp; rm -rf "$T"; mkdir -p "$T"
  get "https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_TAG/llama-$LLAMA_TAG-bin-ubuntu-x64.tar.gz" "$LLAMA_SHA" "$T/llama.tgz"
  tar -xzf "$T/llama.tgz" -C "$T" --strip-components=1 && rm -f "$T/llama.tgz" || fail "archive llama.cpp illisible"
  echo "$LLAMA_TAG" > "$T/VERSION"
  rm -rf "$J/llama" && mv "$T" "$J/llama"
fi

step 6 "IA locale (modèle adapté à la mémoire)"
models

step 7 "Entraînement du mot d'éveil « Jarvis » (10 à 20 min)"
if [ ! -f "$J/wake/jarvis.npz" ]; then
  JARVIS_HOME=$J nice -n 10 "$PY" -I "$HERE/train_wake.py" | while IFS= read -r line; do echo "INFO $line"; done
  [ -f "$J/wake/jarvis.npz" ] || fail "l'entraînement du mot d'éveil a échoué"
fi
echo OK
