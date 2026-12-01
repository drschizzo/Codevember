// Décors : les flamants et les touffes tiennent debout sur le sol (seuls les
// pieds et les souches y entrent, de quelques centimètres ; les branches
// basses des sapins, dans la neige) et restent hors du trajet de la caméra.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProps } from '../src/gen/props.js';

const H = (x, z) => 0.3 * Math.sin(x / 7) + 0.2 * Math.cos(z / 5);

for (const kind of ['flamingos', 'yuccas', 'firs']) {
  test(`décors ${kind} : rien sous le sol au-delà de 12 cm, rien à moins de 6 m de la bouche`, () => {
    const P = buildProps(kind, { H }, 'ix', { side: 1 });
    assert.ok(P.count > 20);
    let below = 0, near = 0;
    for (let i = 0; i < P.position.length; i += 3) {
      const x = P.position[i], y = P.position[i + 1], z = P.position[i + 2];
      // (le tronc et les branches basses d'un sapin s'enfoncent dans la neige)
      if (y < H(x, z) - (kind === 'firs' && P.pa[i / 3 * 4] <= 2 ? 0.45 : 0.12)) below++;
      if (Math.hypot(x, z) < 5.5) near++;
      assert.ok(Number.isFinite(x + y + z));
    }
    assert.equal(below, 0);
    assert.equal(near, 0);
  });
}

test('flamants : des troupes, de part et d\'autre', () => {
  const P = buildProps('flamingos', { H }, 'ix', { side: -1 });
  assert.ok(P.count >= 30);
});
