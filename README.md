# Safety
350 characters


## Landlord coach

Take a photo when it's your turn. It reads your cards and the table, works out what
everyone just played, and sends the best move to your phone, where RayNeo iO glasses
pick it up as a notification.

### Run it

1. On your computer, install [Python](https://www.python.org/downloads/) 3.8 or newer.
2. Download this folder (**Code → Download ZIP**) and unzip it.
3. Run `python landlord.py`. The first run downloads about 56 MB of trained models.
4. Scan the QR code with your phone. Both devices need to be on the same Wi-Fi.
5. Keep the page with the QR code open. That page reads your photos, because the
   computer is much faster at it than the phone.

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

1. Pick your seat, and on your first turn take a photo of your hand. If someone has
   already played, get those cards in the picture too.
2. Check the hand it read, add any joker you hold, and tap **Start playing**.
3. After that, take one photo each time it's your turn, showing your hand and the
   cards on the table. The best move follows a few seconds later.

Every photo counts as your turn. Taking a second one of the same turn is fine.

For photos that read well:

- Fan your hand so every corner shows, and keep your fingers off the corners.
- Spread out the cards on the table so their corners show too.
- Leave a gap between your hand and the table cards, and between two players' cards.
- Clear away or turn over cards from earlier rounds.

The glasses also say what the move beats, such as "Beats 9 9". If that isn't what's on
the table, the photo was misread: tap **Retake**, or **Fix** to correct it by hand.

Play with people who know you're using it. Against anyone who doesn't, it's cheating.

### What to expect

- **Jokers:** the reader doesn't know them. Add yours at the start, and tap **Fix** when
  someone else plays one.
- **Who played it:** one photo can't always tell which of the other two played a card. If
  it picked the wrong one, one tap swaps them.
- **Cards:** it needs a deck with English letters (J, Q, K, A).
- **Advice:** the player is [DouZero](https://github.com/kwai/DouZero). It covers playing the
  cards, not bidding, and follows DouZero's rules, so house rules may differ.

### Without a computer

Hosted on any https site, such as GitHub Pages, the same files work with no computer.
The phone then reads the photos and sends the notifications itself, through Chrome.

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
