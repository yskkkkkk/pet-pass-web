/**
 * PR 뮤테이션 대상 고르기 (scripts/mutation-targets.js)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../scripts/mutation-targets');

const PATTERNS = [
  'lib/game/**/*.js',
  'api/game.js',
  'public/game/*/show.js',
  'scripts/sync-stores.js:217-226',
  '!lib/game/games/minority/questions.js'
];
const CONFIG = { testRunner: 'command', mutate: PATTERNS, thresholds: { break: 95 } };
const base = (extra = {}) => ({ config: CONFIG, baseConfig: CONFIG, changed: [], deleted: [], allFiles: [], ...extra });

test('글로브: ** 는 폴더 0개 이상, * 는 한 폴더 안, 점 같은 글자는 그대로', () => {
  const re = T.globToRegExp('lib/game/**/*.js');
  assert.equal(re.test('lib/game/round.js'), true, '폴더 0개');
  assert.equal(re.test('lib/game/games/redblue/rules.js'), true, '폴더 여러 개');
  assert.equal(re.test('lib/game/round.ts'), false);
  assert.equal(re.test('lib/gamex/round.js'), false);
  assert.equal(re.test('xlib/game/round.js'), false, '앞에서부터 맞아야 한다');
  assert.equal(re.test('lib/game/round.js.bak'), false, '끝까지 맞아야 한다');
  const one = T.globToRegExp('public/game/*/show.js');
  assert.equal(one.test('public/game/redblue/show.js'), true);
  assert.equal(one.test('public/game/a/b/show.js'), false, '* 는 폴더를 넘지 않는다');
  assert.equal(T.globToRegExp('api/game.js').test('api/gameXjs'), false, '점은 아무 글자가 아니다');
  const tail = T.globToRegExp('docs/**');
  assert.equal(tail.test('docs/a/b.md'), true, '끝의 ** 는 모든 하위 파일');
  assert.equal(T.globToRegExp('a+b(c)').test('a+b(c)'), true, '정규식 기호는 글자 그대로');
  const mid = T.globToRegExp('a/*x/c.js');
  assert.equal(mid.test('a/yx/c.js'), true);
  assert.equal(mid.test('a/c.js'), false, '* 다음이 /가 아니면 폴더 0개가 아니다');
  const inner = T.globToRegExp('x**y');
  assert.equal(inner.test('x/1/y'), true);
  assert.equal(inner.test('x/1/z'), false, '** 뒤 글자도 맞아야 한다');
});

test('항목 읽기: 제외(!)와 줄 범위', () => {
  assert.deepEqual(T.parsePattern('lib/game/**/*.js'), { negate: false, glob: 'lib/game/**/*.js', range: '' });
  assert.deepEqual(T.parsePattern('!lib/x.js'), { negate: true, glob: 'lib/x.js', range: '' });
  assert.deepEqual(T.parsePattern('scripts/sync-stores.js:217-226'), { negate: false, glob: 'scripts/sync-stores.js', range: ':217-226' });
  assert.deepEqual(T.parsePattern('a:b.js'), { negate: false, glob: 'a:b.js', range: '' }, '숫자 범위가 아니면 파일 이름');
  assert.deepEqual(T.parsePattern('a.js:1-5x'), { negate: false, glob: 'a.js:1-5x', range: '' }, '범위는 끝에 있어야 한다');
});

test('대상 고르기: 목록 순서대로, 뒤의 제외가 앞에서 고른 것을 뺀다, 줄 범위는 그대로, 같은 파일은 한 번', () => {
  const files = [
    'lib/game/round.js',
    'lib/game/games/minority/questions.js',
    'scripts/sync-stores.js',
    'public/game/redblue/show.js',
    'public/game/redblue/stage.js',
    'docs/dev_history.md',
    'lib/game/round.js'
  ];
  assert.deepEqual(T.selectTargets(PATTERNS, files), ['lib/game/round.js', 'scripts/sync-stores.js:217-226', 'public/game/redblue/show.js']);
  assert.deepEqual(T.selectTargets(['!lib/a.js', 'lib/*.js'], ['lib/a.js']), ['lib/a.js'], '제외 뒤에 다시 넣으면 대상');
  assert.deepEqual(T.selectTargets(PATTERNS, []), []);
});

test('설정 비교: mutate 밖이 바뀌었을 때만', () => {
  assert.equal(T.settingsChanged(CONFIG, { ...CONFIG, mutate: ['x.js'] }), false);
  assert.equal(T.settingsChanged(CONFIG, { ...CONFIG, thresholds: { break: 90 } }), true);
  assert.equal(T.settingsChanged(CONFIG, { ...CONFIG, ignorePatterns: ['dist'] }), true);
});

test('판단: 바뀐 파일 중 대상만 (일부)', () => {
  const r = T.decide(base({ changed: ['lib/game/round.js', 'docs/a.md', 'test/unit/x.test.js'] }));
  assert.deepEqual(r, { mode: 'some', mutate: 'lib/game/round.js', reason: '1개 파일' });
  const two = T.decide(base({ changed: ['api/game.js', 'lib/game/core.js'] }));
  assert.equal(two.mutate, 'api/game.js,lib/game/core.js');
  assert.equal(two.reason, '2개 파일');
});

test('판단: 대상이 없으면 none (문서·화면·테스트 추가만 바뀐 PR)', () => {
  assert.deepEqual(T.decide(base({ changed: ['docs/a.md', 'public/game/redblue/stage.js', 'test/unit/new.test.js'] })),
    { mode: 'none', reason: '바뀐 파일 중 뮤테이션 대상 없음' });
  assert.equal(T.decide(base()).mode, 'none');
});

test('판단: 의존성이 바뀌면 전체 (지운 경우도)', () => {
  assert.deepEqual(T.decide(base({ changed: ['lib/game/round.js', 'package.json'] })), { mode: 'all', reason: 'package.json 변경' });
  assert.deepEqual(T.decide(base({ changed: ['package-lock.json'] })), { mode: 'all', reason: 'package-lock.json 변경' });
  assert.equal(T.decide(base({ deleted: ['package-lock.json'] })).mode, 'all');
  assert.deepEqual(T.FULL_TRIGGERS, ['package.json', 'package-lock.json']);
});

test('판단: mutate 밖의 뮤테이션 설정이 바뀌면 전체', () => {
  const r = T.decide(base({ config: { ...CONFIG, ignorePatterns: ['dist'] }, changed: ['stryker.config.json'] }));
  assert.deepEqual(r, { mode: 'all', reason: 'stryker.config.json의 mutate 밖 설정 변경' });
});

test('판단: 단위 테스트 파일을 지우면 전체 (다른 폴더의 파일을 지운 건 아님)', () => {
  assert.deepEqual(T.decide(base({ deleted: ['test/unit/api-core.test.js'] })), { mode: 'all', reason: '단위 테스트 삭제: test/unit/api-core.test.js' });
  assert.equal(T.decide(base({ deleted: ['test/e2e/a.spec.js', 'docs/old.md'] })).mode, 'none');
});

test('판단: mutate에 새로 넣은 항목의 파일은 이번에 안 바뀌었어도 대상 (처음 검사), 제외 항목은 새로 넣어도 아님', () => {
  const config = { ...CONFIG, mutate: PATTERNS.concat(['public/store-requests.js', '!lib/game/games/auction/items.js']) };
  const r = T.decide(base({
    config,
    changed: ['stryker.config.json', 'lib/game/round.js'],
    allFiles: ['public/store-requests.js', 'lib/game/games/auction/items.js', 'lib/game/round.js', 'lib/pet-response.js', 'api/game.js']
  }));
  assert.deepEqual(r, { mode: 'some', mutate: 'lib/game/round.js,public/store-requests.js', reason: '2개 파일' }, '이미 있던 항목의 안 바뀐 파일(api/game.js)은 아님');
  const ranged = T.decide(base({
    config: { ...CONFIG, mutate: ['scripts/a.js:1-5'] },
    baseConfig: { ...CONFIG, mutate: [] },
    allFiles: ['scripts/a.js']
  }));
  assert.equal(ranged.mutate, 'scripts/a.js:1-5', '줄 범위 항목도 범위 그대로');
});

test('출력: GitHub Actions 형식', () => {
  assert.equal(T.outputLines({ mode: 'some', mutate: 'a.js,b.js', reason: 'x' }), 'mode=some\nmutate=a.js,b.js\n');
  assert.equal(T.outputLines({ mode: 'all', reason: 'x' }), 'mode=all\n');
  assert.equal(T.outputLines({ mode: 'none', reason: 'x' }), 'mode=none\n');
});
