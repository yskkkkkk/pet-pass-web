/**
 * PR 뮤테이션 대상 고르기 — PR에서 바뀐 파일 중 stryker.config.json의 mutate 목록에 드는 것만 돌린다.
 * (전체를 돌리면 PR마다 30~40분이 걸려서. 전체는 매주·수동 실행에서 돌린다 — .github/workflows/test.yml)
 *
 * 사용: node scripts/mutation-targets.js <비교 기준, 예: origin/main> [비교 대상, 기본 HEAD]
 * 출력은 GitHub Actions의 $GITHUB_OUTPUT 형식 (사람이 읽는 설명은 stderr로):
 *   mode=all    전체를 돌린다: 의존성(package.json·잠금 파일)이나 mutate 밖의 뮤테이션 설정이 바뀌었거나,
 *               단위 테스트 파일을 지웠을 때
 *   mode=some   mutate=<쉼표로 이은 대상>  (줄 범위가 있는 항목은 '파일:10-20' 그대로)
 *   mode=none   돌릴 대상이 없다
 *
 * mutate 목록에 새로 넣은 항목은 그 파일이 이번 PR에서 바뀌지 않았어도 대상에 넣는다 (처음 검사하는 파일이라서).
 * 놓치는 경우: 소스는 그대로인데 테스트만 약해진 PR(테스트 수정)은 여기서 못 잡고, 매주 전체 실행에서 잡힌다.
 */
const { execFileSync } = require('child_process');

// 바뀌면 모든 결과가 달라질 수 있는 파일 (전체를 돌린다)
const FULL_TRIGGERS = ['package.json', 'package-lock.json'];
const CONFIG = 'stryker.config.json';

/** stryker 글로브(** / *)를 정규식으로. '**\/'는 폴더 0개 이상 */
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*' && glob[i + 2] === '/') {
      re += '(?:.*/)?';
      i += 2;
    } else if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i += 1;
    } else if (c === '*') {
      re += '[^/]*';
    } else {
      re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + re + '$');
}

/** mutate 항목 하나 → { negate: '!'로 시작(제외), glob, range: ':10-20' 줄 범위 또는 '' } */
function parsePattern(pattern) {
  const negate = pattern.startsWith('!');
  const body = negate ? pattern.slice(1) : pattern;
  const m = /(.*):(\d+-\d+)$/.exec(body); // (.*)가 앞에서부터 잡으므로 ^는 없어도 같다
  return { negate, glob: m ? m[1] : body, range: m ? ':' + m[2] : '' };
}

/**
 * 파일 중 뮤테이션 대상. stryker처럼 목록 순서대로 적용한다 (뒤의 '!' 항목이 앞에서 고른 것을 뺀다)
 * @param {string[]} patterns  stryker.config.json의 mutate
 * @param {string[]} files
 * @returns {string[]} --mutate에 넘길 대상 (같은 파일은 한 번만)
 */
function selectTargets(patterns, files) {
  const rules = patterns.map(parsePattern).map((p) => ({ ...p, re: globToRegExp(p.glob) }));
  const out = [];
  for (const file of new Set(files)) {
    let hit = null;
    for (const r of rules) {
      if (r.re.test(file)) hit = r.negate ? null : r;
    }
    if (hit) out.push(file + hit.range);
  }
  return out;
}

/** 두 설정이 mutate 밖에서 다른지 */
function settingsChanged(before, after) {
  const rest = (cfg) => JSON.stringify({ ...cfg, mutate: undefined });
  return rest(before) !== rest(after);
}

/**
 * @param {object} d
 *   config      지금 stryker.config.json
 *   baseConfig  비교 기준의 stryker.config.json
 *   changed     바뀐(지우지 않은) 파일
 *   deleted     지운 파일
 *   allFiles    지금 저장소의 모든 파일 (mutate에 새로 넣은 항목에 드는 파일을 찾을 때)
 * @returns {{ mode: 'all'|'some'|'none', mutate?: string, reason: string }}
 */
function decide({ config, baseConfig, changed, deleted, allFiles }) {
  const trigger = changed.concat(deleted).find((f) => FULL_TRIGGERS.includes(f));
  if (trigger) return { mode: 'all', reason: trigger + ' 변경' };
  if (settingsChanged(baseConfig, config)) return { mode: 'all', reason: CONFIG + '의 mutate 밖 설정 변경' };
  const removedTest = deleted.find((f) => f.startsWith('test/unit/'));
  if (removedTest) return { mode: 'all', reason: '단위 테스트 삭제: ' + removedTest };

  // 새로 넣은 항목 (새로 넣은 제외 항목('!')은 아래에서 어떤 파일도 고르지 않는다)
  const added = config.mutate.filter((p) => !baseConfig.mutate.includes(p));
  const firstTime = selectTargets(added, allFiles).map((t) => parsePattern(t).glob);
  const targets = selectTargets(config.mutate, changed.concat(firstTime));
  if (targets.length === 0) return { mode: 'none', reason: '바뀐 파일 중 뮤테이션 대상 없음' };
  return { mode: 'some', mutate: targets.join(','), reason: targets.length + '개 파일' };
}

/** $GITHUB_OUTPUT에 쓸 줄 */
function outputLines(result) {
  const lines = ['mode=' + result.mode];
  if (result.mutate) lines.push('mutate=' + result.mutate);
  return lines.join('\n') + '\n';
}

// Stryker disable all: git을 읽어 위 함수에 넘기는 명령줄 입구 (CI와 화면 밖 실행으로 확인한다)
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function main(argv) {
  const [base, head = 'HEAD'] = argv;
  if (!base) throw new Error('사용: node scripts/mutation-targets.js <비교 기준> [비교 대상]');
  const files = (filter) => git(['diff', '--name-only', '--diff-filter=' + filter, base + '...' + head]).split('\n').filter(Boolean);
  const from = git(['merge-base', base, head]).trim();
  const result = decide({
    config: JSON.parse(git(['show', head + ':' + CONFIG])),
    baseConfig: JSON.parse(git(['show', from + ':' + CONFIG])),
    changed: files('d'),
    deleted: files('D'),
    allFiles: git(['ls-tree', '-r', '--name-only', head]).split('\n').filter(Boolean)
  });
  process.stderr.write('[뮤테이션 대상] ' + result.mode + ' — ' + result.reason + (result.mutate ? '\n  ' + result.mutate.split(',').join('\n  ') : '') + '\n');
  process.stdout.write(outputLines(result));
}

if (require.main === module) main(process.argv.slice(2));
// Stryker restore all

module.exports = { FULL_TRIGGERS, globToRegExp, parsePattern, selectTargets, settingsChanged, decide, outputLines };
