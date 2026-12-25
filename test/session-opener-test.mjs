import assert from "node:assert";

const LIB = new URL("../lib/index.js", import.meta.url);
const mod = await import(LIB.href);
const { sessionOpenerOf } = mod;
assert.equal(typeof sessionOpenerOf, "function", "lib/index.js 应导出 sessionOpenerOf");

function makeFakeService() {
  const opened = [];
  const service = {
    manager: {
      select: (id) => { opened.push(id); },
    },
    openSession: function openSession(id) {
      this.manager.select(id);
    },
  };
  return { service, opened };
}

let passed = 0;
const ok = (name) => { passed += 1; console.log(`  PASS  ${name}`); };

{
  const { service } = makeFakeService();
  const f = service.openSession;
  let threw = null;
  try { f("sess-x"); } catch (e) { threw = String(e?.message ?? e); }
  assert.ok(
    threw && /reading 'manager'/.test(threw),
    `旧姿势应抛 'manager' 相关错误，实际: ${threw}`,
  );
  ok("复现旧 bug：解构方法调用 → reading 'manager'（证明 bug 真实存在）");
}

{
  const { service, opened } = makeFakeService();
  const jump = sessionOpenerOf(service);
  assert.equal(typeof jump, "function", "应有跳转函数");
  jump("sess-1");
  jump("sess-2");
  assert.deepEqual(opened, ["sess-1", "sess-2"], "manager.select 应被按序调用（this 绑定正确）");
  ok("sessionOpenerOf 跳转成功（this 绑定正确）");
}

{
  assert.equal(sessionOpenerOf(undefined), undefined, "服务缺失 → undefined");
  assert.equal(sessionOpenerOf({}), undefined, "服务无 open → undefined");
  assert.equal(sessionOpenerOf({ openSession: "not-a-fn" }), undefined, "open 非函数 → undefined");
  ok("降级分支：无服务 / 无 open / open 非函数 → undefined");
}

console.log(`\n✔ session-opener 单元测试全部通过（${passed} 项）`);