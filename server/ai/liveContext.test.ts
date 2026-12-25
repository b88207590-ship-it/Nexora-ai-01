import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detectLiveQueryIntents,
  extractNewsRouting,
  extractWeatherCity,
  needsRealtimeLocalData,
} from '../../src/lib/liveQuery.ts';
import {
  buildCurrentTimeContext,
  decodeXmlEntities,
  describeWmoWeatherCode,
  parseRssItems,
} from './liveContext.ts';

test('detects English and Telugu live time queries', () => {
  assert.equal(detectLiveQueryIntents('What time is it in America right now?').time, true);
  assert.equal(detectLiveQueryIntents('ఇప్పుడు అమెరికా టైం ఎంత అయింది?').time, true);
  assert.equal(needsRealtimeLocalData('What is today date?'), true);
  assert.equal(needsRealtimeLocalData('Explain photosynthesis'), false);
});

test('detects weather intent and extracts English & Telugu cities', () => {
  const en = detectLiveQueryIntents('What is the weather in Hyderabad today?');
  assert.equal(en.weather, true);
  assert.equal(en.weatherCity, 'Hyderabad');

  const te = detectLiveQueryIntents('ఈరోజు విజయవాడలో వాతావరణం ఎలా ఉంది?');
  assert.equal(te.weather, true);
  assert.equal(te.weatherCity, 'Vijayawada');
  assert.equal(te.prefersTelugu, true);

  assert.equal(extractWeatherCity('Live weather report in New York'), 'New York');
  assert.equal(extractWeatherCity('Tell me temperature in Tokyo'), 'Tokyo');
  assert.equal(extractWeatherCity('Give me live weather report'), null);
});

test('routes news queries across world, telugu, india, and search topics', () => {
  assert.deepEqual(extractNewsRouting('Give me worldwide breaking news today', false), {
    region: 'world',
    query: null,
  });
  assert.deepEqual(extractNewsRouting('ఈరోజు ప్రపంచ వార్తలు చెప్పు', true), {
    region: 'world',
    query: null,
  });
  assert.deepEqual(extractNewsRouting('ఈరోజు తాజా వార్తలు చెప్పు', true), {
    region: 'telugu',
    query: null,
  });
  assert.deepEqual(extractNewsRouting('India news headlines today', false), {
    region: 'india',
    query: null,
  });
  assert.deepEqual(extractNewsRouting('Latest cricket score news', false), {
    region: 'search',
    query: 'cricket score',
  });
});

test('detects live currency exchange rate queries', () => {
  assert.equal(detectLiveQueryIntents('What is USD to INR exchange rate today?').currency, true);
  assert.equal(detectLiveQueryIntents('డాలర్ నుండి రూపాయి విలువ ఎంత?').currency, true);
});

test('buildCurrentTimeContext formats accurate UTC and America ET times', () => {
  // 2026-12-23T17:00:00Z => 12:00 PM EST in New York, 10:30 PM IST in India
  const fixed = new Date('2026-12-23T17:00:00Z');
  const ctx = buildCurrentTimeContext(fixed);
  assert.match(ctx, /UTC:.*5:00 PM/);
  assert.match(ctx, /India \(IST\):.*10:30 PM/);
  assert.match(ctx, /USA – New York \/ Eastern \(ET\):.*12:00 PM/);
  assert.match(ctx, /USA – Los Angeles \/ Pacific \(PT\):.*9:00 AM/);
});

test('parseRssItems decodes XML entities and ignores invalid links', () => {
  const xml = `
    <rss><channel>
      <item>
        <title><![CDATA[Breaking: Markets rise &amp; rally]]></title>
        <link>https://example.com/news/1</link>
        <pubDate>Wed, 23 Dec 2026 16:00:00 GMT</pubDate>
        <source url="https://example.com">Example News</source>
      </item>
      <item>
        <title>Bad link item</title>
        <link>javascript:alert(1)</link>
      </item>
      <item>
        <title>Don&#39;t miss this update</title>
        <link>https://example.com/news/2</link>
      </item>
    </channel></rss>
  `;
  const items = parseRssItems(xml, 5);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Breaking: Markets rise & rally');
  assert.equal(items[0].source, 'Example News');
  assert.equal(items[1].title, "Don't miss this update");
  assert.equal(decodeXmlEntities('A &amp; B &quot;C&quot;'), 'A & B "C"');
});

test('describeWmoWeatherCode maps standard weather codes', () => {
  assert.equal(describeWmoWeatherCode(0), 'Clear sky');
  assert.equal(describeWmoWeatherCode(3), 'Overcast');
  assert.equal(describeWmoWeatherCode(63), 'Moderate rain');
  assert.equal(describeWmoWeatherCode(95), 'Thunderstorm');
});
