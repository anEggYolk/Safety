# Safety
350 characters


## Landlord coach

Reads your Dou Dizhu (landlord) hand from a photo, works out the best move, and
sends it to your phone, where RayNeo iO glasses pick it up as a notification.

### Run it

1. On your computer, install [Python](https://www.python.org/downloads/) 3.8 or newer.
2. Download this folder (**Code → Download ZIP**) and unzip it.
3. Run `python landlord.py`. The first run downloads about 56 MB of trained models.
4. Scan the QR code with your phone. Both devices need to be on the same Wi-Fi.

School and work Wi-Fi often stops devices reaching each other. If the link won't
open, turn on your phone's hotspot, connect the computer to it, and run it again.

### Link the glasses

The iO glasses have no camera and no public developer kit, so your phone takes the
photos and the glasses show its notifications.

1. Pair the glasses with the RayNeo app as usual.
2. Install the free [ntfy](https://ntfy.sh) app on your phone.
3. On the page you scanned, tap **Link my glasses**, then **Send a test**.
4. If the test reaches your phone but not the glasses, allow ntfy in the RayNeo
   app's notification settings.

Moves go through ntfy.sh, a free public service, under a random name. Photos never
leave your phone and computer. They are saved in `pictures/`.

### Play

Pick your seat, scan your hand, and tap in any joker you hold: the reader doesn't
know jokers. After that, tap in or scan what the others play. On your turn you get
the best move, its estimated chance to win, and the next best options.

Play with people who know you're using it. Against anyone who doesn't, it's cheating.

### What to expect

- **Reading cards:** fan the hand so every corner shows and fills the picture. It needs
  a deck with English letters (J, Q, K, A). Always check the hand before you start.
- **Advice:** the player is [DouZero](https://github.com/kwai/DouZero). It covers playing the
  cards, not bidding, and follows DouZero's rules, so house rules may differ.

### Without a computer

Hosted on any https site, such as GitHub Pages, the same files work with no computer.
The page then uses the live camera and sends notifications itself, through Chrome.

### Tests

```bash
node --test
python -m unittest discover test
```

`test/parity.test.mjs` replays games recorded from the original DouZero and checks that
this version offers the same moves and feeds the networks the same numbers.

### Credits

- [DouZero](https://github.com/kwai/DouZero) (Apache-2.0): rules and trained players, with weights from
  [this mirror](https://huggingface.co/palemoky/douzero-baselines).
- [lgd-cards-gen3](https://huggingface.co/sroot/lgd-cards-gen3) (AGPL-3.0): the card reader. It is
  downloaded, not included here. Its licence has conditions if you offer this as a service.
- [ONNX Runtime](https://onnxruntime.ai) (MIT), [Besley](https://github.com/indestructible-type/Besley) and
  Hanken Grotesk (OFL). Licence texts are in `licenses/`.
