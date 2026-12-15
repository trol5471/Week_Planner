const endpoint = 'https://api.anthropic.com/v1/messages';

export async function rankCandidates(context, apiKey, model) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1200,
      system: [
        'You help an exchange student choose meaningful, realistic activities from a supplied list.',
        'Return only JSON with this shape: {"candidateIds":["id", ...]}.',
        'Order the supplied feasible candidate IDs by fit. Never add an ID, event, place, opening hour, price, route, or transport service.',
        'Respect the user goals, reflections, interests, budget, energy and the week context. Prefer a varied mix and genuine shared experiences without forcing social contact.',
        'The caller applies schedule, budget, location and transportation hard constraints again after ranking.',
      ].join(' '),
      messages: [{ role: 'user', content: JSON.stringify(context) }],
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message ?? `Anthropic request failed (${response.status}).`);
  const text = payload.content?.find((block) => block.type === 'text')?.text;
  if (!text) throw new Error('The AI provider returned no ranking.');
  return JSON.parse(text);
}
