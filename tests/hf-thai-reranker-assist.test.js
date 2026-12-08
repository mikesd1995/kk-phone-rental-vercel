'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const HF = require('../server/hf-thai-reranker-assist.js');

test('Thai Buddhist Era, English month dates, and Thai/English Bangkok venue aliases normalize deterministically with bounds', () => {
  assert.equal(HF.normalizeIsoDate('26 ธ.ค. 2569'), '2026-12-26');
  assert.equal(HF.normalizeIsoDate('19/12/2569'), '2026-12-19');
  assert.equal(HF.normalizeIsoDate('19 Dec 2026'), '2026-12-19');
  assert.equal(HF.normalizeIsoDate('2026-02-30'), '');
  assert.equal(HF.normalizeIsoDate('2026-13-01'), '');
  assert.match(HF.normalizeEventText('อิมแพ็ค อารีน่า เมืองทองธานี'), /impact_arena/);
  assert.match(HF.normalizeEventText('IMPACT Arena, Muang Thong Thani'), /impact_arena/);
  assert.match(HF.normalizeEventText('พารากอน ฮอลล์'), /paragon_hall/);
  assert.match(HF.normalizeEventText('ไอคอนสยาม'), /iconsiam_hall/);
});

test('path traversal and malformed model IDs are strictly rejected before any outbound request', () => {
  for (const bad of ['../v1', '../../etc', 'org/..', 'org/repo/../x', 'org/repo:provider', 'bare-model', 'org/repo?x=1']) {
    assert.throws(() => HF.inferenceModelUrl(bad), /INVALID_HF_MODEL/);
  }
  assert.equal(HF.inferenceModelUrl('BAAI/bge-reranker-v2-m3'), 'https://router.huggingface.co/hf-inference/models/BAAI/bge-reranker-v2-m3');
  assert.equal(HF.safeModelId('Qwen/Qwen2.5-72B-Instruct:together', { allowProviderSuffix: true }), 'Qwen/Qwen2.5-72B-Instruct:together');
});

test('zero-cost local hybrid reranker ranks Thai/EN cross-lingual match first and blocks hard date & show_id conflicts', async () => {
  const query = {
    show_id: 'SHOW-01',
    event_name: 'JASP.ER TEMPTATION CONCERT',
    venue: 'อิมแพ็ค อารีน่า เมืองทองธานี',
    event_date: '19 Dec 2026'
  };
  const candidates = [
    { event_id: 'EVT-WRONG-DATE', event_name: 'JASP.ER TEMPTATION CONCERT', venue: 'IMPACT Arena', start_date: '2026-12-20' },
    { event_id: 'EVT-WRONG-SHOW', show_id: 'SHOW-02', event_name: 'JASP.ER TEMPTATION CONCERT', venue: 'IMPACT Arena', event_date: '2026-12-19' },
    { event_id: 'EVT-OTHER', event_name: 'Boss & Noeul Fansign', venue: 'ICONSIAM Hall', event_date: '2026-12-19' },
    { event_id: 'EVT-EXACT', show_id: 'SHOW-01', event_name: 'JASP.ER TEMPTATION CONCERT', venue: 'IMPACT Arena, Muang Thong Thani', event_date: '19 ธ.ค. 2569' }
  ];

  const out = await HF.rerankEventCandidates(query, candidates, { env: {} });
  assert.equal(out.status, 'LOCAL_HYBRID_READY');
  assert.equal(out.authoritative, false);
  assert.equal(out.production_writes, 0);
  assert.equal(out.conflicts_blocked, 2);
  assert.equal(out.results[0].candidate.event_id, 'EVT-EXACT');
  assert.ok(out.results[0].score > out.results[1].score);
});

test('optional HF cross-encoder reranker and Qwen structured extraction validate schema, cap response size, and redact tokens', async () => {
  const env = { HF_EVENT_ASSIST_ENABLED: 'true', HF_TOKEN: 'hf_synthetic_secret_token_999' };
  const rerankOut = await HF.rerankEventCandidates(
    { event_name: 'Test Concert', venue: 'IMPACT Arena', event_date: '2026-12-20' },
    [{ event_id: 'E1', event_name: 'Test Concert', venue: 'อิมแพ็ค อารีน่า', event_date: '2026-12-20' }],
    {
      env,
      fetchImpl: async (url, opts) => {
        assert.equal(opts.redirect, 'error');
        assert.match(url, /router\.huggingface\.co\/hf-inference\/models\/BAAI\/bge-reranker-v2-m3$/);
        return { ok: true, status: 200, text: async () => JSON.stringify([{ label: 'LABEL_0', score: 0.96 }]) };
      }
    }
  );
  assert.equal(rerankOut.status, 'HF_HYBRID_READY');
  assert.equal(rerankOut.authoritative, false);
  assert.equal(rerankOut.production_writes, 0);
  assert.ok(rerankOut.results[0].hf_score >= 0.95);

  // NaN score falls back safely to local score without poisoning ranking
  const nanOut = await HF.rerankEventCandidates(
    { event_name: 'Test Concert', venue: 'IMPACT Arena', event_date: '2026-12-20' },
    [{ event_id: 'E1', event_name: 'Test Concert', venue: 'IMPACT Arena', event_date: '2026-12-20' }],
    { env, fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify([{ score: null }]) }) }
  );
  assert.equal(nanOut.status, 'LOCAL_HYBRID_FALLBACK');
  assert.equal(Number.isFinite(nanOut.results[0].score), true);

  // Valid structured extraction
  const extractOut = await HF.extractStructuredEvent('งาน JASP.ER คอนเสิร์ต วันที่ 19 ธ.ค. 2569 ที่ อิมแพ็ค อารีน่า', {
    env,
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://router.huggingface.co/v1/chat/completions');
      assert.equal(opts.redirect, 'error');
      const body = JSON.parse(opts.body);
      assert.equal(body.response_format.type, 'json_schema');
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                event_name: 'JASP.ER Concert',
                artist: 'JASP.ER',
                venue: 'IMPACT Arena',
                event_date_iso: '2569-12-19',
                event_type: 'CONCERT',
                confidence: 0.94
              })
            }
          }]
        })
      };
    }
  });
  assert.equal(extractOut.status, 'HF_EXTRACTED');
  assert.equal(extractOut.extracted.event_date_iso, '2026-12-19');
  assert.equal(extractOut.authoritative, false);

  // Invalid schema output from LLM fails closed
  const badSchema = await HF.extractStructuredEvent('Test event', {
    env,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: '[]' } }] })
    })
  });
  assert.equal(badSchema.status, 'HF_EXTRACTION_SCHEMA_INVALID');

  // Oversized response rejected upfront via content-length
  const oversized = await HF.extractStructuredEvent('Test event', {
    env,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: k => (k === 'content-length' ? '99999999' : null) },
      text: async () => { throw new Error('must not read oversized body'); }
    })
  });
  assert.equal(oversized.status, 'HF_EXTRACTION_FAILED_FAIL_CLOSED');
  assert.match(oversized.reason, /HF_RESPONSE_TOO_LARGE/);

  // Object error message extracted cleanly and secret redacted
  const failOut = await HF.extractStructuredEvent('Test event', {
    env,
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: 'Invalid Bearer hf_synthetic_secret_token_999' } })
    })
  });
  assert.equal(failOut.status, 'HF_EXTRACTION_FAILED_FAIL_CLOSED');
  assert.doesNotMatch(JSON.stringify(failOut), /hf_synthetic_secret_token_999|\[object Object\]/);
});
