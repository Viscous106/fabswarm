#!/bin/sh
# usage: mine.sh NN name   -> generate, validate, render preview
W=/tmp/claude-1000/-home-viscous-Viscous-hackathon-web3-agenticMarkets/ed859f40-9a57-440d-bc8e-ee92ef9328ff/scratchpad/hld
D=/home/viscous/Viscous/hackathon/web3/agenticMarkets/docs/diagrams
cd $W/dg && OUT=$D/ PYTHONPATH=$W/dg python3 d$1.py $W || exit 1
python3 $W/validate.py $D/$1-$2.excalidraw
python3 $W/render.py $D/$1-$2.excalidraw $TMPDIR/$1.svg && magick -density 96 $TMPDIR/$1.svg $D/preview/$1-$2.png
