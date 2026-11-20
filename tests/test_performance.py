"""Performance regressions: routing, cache isolation and concurrent execution (no AWS/LLM calls)."""
import json
import os
import subprocess
import sys
from threading import Barrier

import pytest

from backend import agent, config, db, handler
from backend.tools import analytics as A


def test_handler_import_is_light():
    code = '''
import sys
from backend import handler
assert handler.route('GET', '/health', {}, None, {})[0] == 200
assert handler.route('OPTIONS', '/ask', {}, None, {})[0] == 204
assert not {'pandas', 'duckdb', 'langgraph', 'boto3', 'langchain_aws', 'backend.agent'} & sys.modules.keys()
'''
    p = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True)
    assert p.returncode == 0, p.stderr


def test_static_queries_do_not_call_athena(monkeypatch):
    monkeypatch.setattr(config, 'QUERY_ENGINE', 'athena')
    monkeypatch.setattr(db, 'engine', lambda: pytest.fail('fixed query reached Athena'))
    got = db.static_q('SELECT COUNT(*) n FROM it_rooms', ('it_rooms',))
    assert got.iloc[0]['n'] == 176


def test_missing_static_table_falls_back_and_user_sql_stays_remote(monkeypatch, tmp_path):
    calls = []
    class Remote:
        def query(self, sql):
            calls.append(sql)
            return 'remote'
    monkeypatch.setattr(config, 'QUERY_ENGINE', 'athena')
    monkeypatch.setattr(config, 'DATA_DIR', tmp_path)
    monkeypatch.setattr(db, 'engine', lambda: Remote())
    assert db.static_q('SELECT * FROM it_rooms', ('it_rooms',)) == 'remote'
    got, safe = db.run_user_sql('SELECT * FROM buildings')
    assert got == 'remote' and calls == ['SELECT * FROM it_rooms', safe]
    assert safe.endswith('LIMIT 200')
    with pytest.raises(db.QueryError):
        db.run_user_sql('DELETE FROM buildings')
    assert len(calls) == 2


def test_meta_cache_isolated(monkeypatch):
    handler._meta_cached.cache_clear()
    first = handler.route('GET', '/meta', {}, None, {})[1]
    original = json.loads(json.dumps(first))
    first['buildings'][0]['name'] = 'mutated'
    second = handler.route('GET', '/meta', {'site': A.default_site()}, None, {})[1]
    assert second == original
    assert handler._meta_cached.cache_info().misses == 1


def test_briefing_cache_avoids_tools_and_isolates_mutation(monkeypatch):
    agent._briefing_cache.clear()
    first = agent.briefing()
    original = json.loads(json.dumps(first))
    first['widgets'][0]['data'].clear()
    monkeypatch.setattr(A, 'briefing', lambda *_: pytest.fail('briefing was recomputed'))
    assert agent.briefing(A.default_site()) == original
    agent._briefing_cache.clear()


@pytest.mark.parametrize('question,intent', [
    ('310호 왜 그래?', 'room'), ('IT관 310 왜 많이 썼어?', 'room'), ('IT관 어느 방이 이상해?', 'twin_overview'),
    ('지난주 전기 사용량 Top 5 건물', 'ranking'),
])
def test_fast_understand_skips_llm_but_compose_still_runs(monkeypatch, question, intent):
    monkeypatch.setattr(config, 'LLM_PROVIDER', 'bedrock')
    names = []
    def complete(system, user, name='llm'):
        names.append(name)
        assert name == 'compose'
        return {'answer': '도구 결과입니다.', 'suggestions': []}
    monkeypatch.setattr(agent, 'complete_json', complete)
    agent._compose_cached.cache_clear()
    out = agent.ask(question)
    assert out['intent'] == intent
    assert names == ['compose']
    agent._compose_cached.cache_clear()


@pytest.mark.parametrize('question,history', [
    ('310호와 311호 비교해 줘', []), ('310호 지난주 제외하고 왜 많이 썼어?', []),
    ('지난주 전기·가스 둘 다 Top 5', []), ('310호 2025년 5월 왜 그래?', []),
    ('310호 왜 그래?', [{'role': 'user', 'content': '5월만 봐줘'}]),
    ('405호관 왜 많이 썼어?', []), ('어제보다 더 쓴 방은?', []),
])
def test_ambiguous_questions_keep_understand(monkeypatch, question, history):
    monkeypatch.setattr(config, 'LLM_PROVIDER', 'bedrock')
    names = []
    def complete(system, user, name='llm'):
        names.append(name)
        return {'intent': 'chat', 'calls': [{'tool': 'chat', 'args': {}}]}
    monkeypatch.setattr(agent, 'complete_json', complete)
    agent.understand({'question': question, 'history': history, 'trace': []})
    assert names == ['understand']


def test_tools_parallel_order_and_error_isolation(monkeypatch):
    barrier = Barrier(2)
    def first():
        barrier.wait(timeout=5)
        raise ValueError('expected failure')
    def second():
        barrier.wait(timeout=5)
        return A.ToolResult({'n': 2}, [{'type': 'kpi', 'data': []}], ['SELECT 2'])
    monkeypatch.setitem(agent.TOOL_FN, 'first', first)
    monkeypatch.setitem(agent.TOOL_FN, 'second', second)
    out = agent.run_tools({'plan': {'calls': [{'tool': n, 'args': {}} for n in ('first', 'second')]}})
    assert out['results'] == [{'tool': 'first', 'facts': {'error': 'expected failure'}}, {'tool': 'second', 'facts': {'n': 2}}]
    assert [x['tool'] for x in out['trace']] == ['first', 'second']
    assert out['widgets'] == [{'type': 'kpi', 'data': []}]


def test_static_endpoints_in_athena_mode_match_duckdb():
    code = '''
import json, resource
from backend import db, handler
# Any unexpected remote query is a failure. Actual Parquet queries still run.
def remote():
    raise AssertionError('fixed endpoint reached Athena')
if db.config.QUERY_ENGINE == 'athena':
    db.AthenaEngine = remote
out = []
for path, query in [('/meta', {}), ('/twin', {'start':'2026-08-24','days':'7'}),
                    ('/twin/room', {'room_id':'310','date':'2026-08-24'}),
                    ('/twin/anomalies', {}), ('/briefing', {})]:
    status, payload = handler.route('GET', path, query, None, {})
    assert status == 200
    if isinstance(payload, dict):
        payload.pop('trace', None)
        for widget in payload.get('widgets', []):
            if widget['type'] == 'campus_map':
                widget['data'].sort(key=lambda row: row['building_code'])
    out.append(payload)
print(json.dumps(out, ensure_ascii=False, default=str))
'''
    outputs = []
    for engine in ('duckdb', 'athena'):
        env = {**os.environ, 'QUERY_ENGINE': engine, 'LLM_PROVIDER': 'rule', 'TEAM2_API_KEY': ''}
        p = subprocess.run([sys.executable, '-c', code], env=env, capture_output=True, text=True, timeout=60)
        assert p.returncode == 0, p.stderr
        outputs.append(json.loads(p.stdout))
    assert outputs[0] == outputs[1]


def test_compose_cache_full_key_and_mutation(monkeypatch):
    monkeypatch.setattr(config, 'LLM_PROVIDER', 'bedrock')
    agent._compose_cached.cache_clear()
    calls = []
    def complete(system, user, name='llm'):
        calls.append((system, user, name))
        return {'answer': '완료', 'suggestions': ['다음 질문']}
    monkeypatch.setattr(agent, 'complete_json', complete)
    def state(question='q', tail=1, site='a'):
        return {'question': question, 'site': site, 'plan': {'intent': 'sql', 'assumption': None},
                'results': [{'tool': 'sql', 'facts': {'padding': 'x' * 13000, 'tail': tail}}]}
    first = agent.compose(state())
    first['suggestions'].clear()
    assert agent.compose(state())['suggestions'] == ['다음 질문']
    assert len(calls) == 1
    agent.compose(state(tail=2))  # Different beyond the existing 12k prompt boundary.
    agent.compose(state(question='other'))
    agent.compose(state(site='b'))
    monkeypatch.setattr(config, 'BEDROCK_MODEL_ID', 'different-model')
    agent.compose(state())
    assert len(calls) == 5
    assert all(c[2] == 'compose' and len(c[1]) == 12000 for c in calls)
    agent._compose_cached.cache_clear()


@pytest.mark.parametrize('failed', [None, {'answer': '', 'suggestions': []}])
def test_failed_compose_is_retried_and_briefing_not_cached(monkeypatch, failed):
    monkeypatch.setattr(config, 'LLM_PROVIDER', 'bedrock')
    agent._compose_cached.cache_clear()
    agent._briefing_cache.clear()
    calls = []
    def complete(system, user, name='llm'):
        calls.append(name)
        if len(calls) == 1:
            if failed is None:
                raise agent.LLMError('temporary failure')
            return failed
        return {'answer': '복구된 답변', 'suggestions': []}
    monkeypatch.setattr(agent, 'complete_json', complete)
    first = agent.briefing()
    assert first['answer'] != '복구된 답변'
    assert not agent._briefing_cache
    assert agent.briefing()['answer'] == '복구된 답변'
    assert agent.briefing()['answer'] == '복구된 답변'
    assert calls == ['compose', 'compose']
    agent._compose_cached.cache_clear()
    agent._briefing_cache.clear()


def test_briefing_keys_include_site_today_and_model(monkeypatch):
    agent._briefing_cache.clear()
    monkeypatch.setattr(config, 'LLM_PROVIDER', 'rule')
    monkeypatch.setattr(A, 'site_of', lambda site: site or 'a')
    calls = []
    def briefing(site):
        calls.append((site, config.TODAY))
        return A.ToolResult({'site': site, 'top3': [], 'period': config.TODAY})
    monkeypatch.setattr(A, 'briefing', briefing)
    assert agent.briefing('a') == agent.briefing('a')
    agent.briefing('b')
    monkeypatch.setattr(config, 'TODAY', '2026-10-30')
    agent.briefing('a')
    monkeypatch.setattr(config, 'BEDROCK_MODEL_ID', 'changed')
    agent.briefing('a')
    assert calls == [('a', '2026-10-31'), ('b', '2026-10-31'), ('a', '2026-10-30'), ('a', '2026-10-30')]
    agent._briefing_cache.clear()


def test_twin_caches_do_not_leak_mutation():
    from backend.tools import twin
    first = twin.room_detail('310', '2026-08-24')
    original = json.loads(json.dumps(first))
    first['hourly'][0]['kwh'] = -1
    assert twin.room_detail('310', '2026-08-24') == original
    first = twin.week('2026-10-31', 7)
    assert first['hours'] == 24
    original = json.loads(json.dumps(first))
    first['rooms']['310'][0] = -1
    assert twin.week('2026-10-31', 7) == original


@pytest.mark.parametrize('period,expected', [('이번  주', 'this_week'), ('지난\t달', 'last_month'), ('이번\n달', 'this_month')])
def test_fast_plan_preserves_period_whitespace(period, expected):
    plan = agent.fast_plan(f'{period} 전기 Top 3', [], None)
    assert plan['calls'][0]['args']['period_name'] == expected
    assert plan['calls'][0]['args']['n'] == 3
    assert plan['assumption'] is None
