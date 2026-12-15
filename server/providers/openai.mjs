const endpoint = 'https://api.openai.com/v1/chat/completions';

export async function rankCandidates(context, apiKey, model) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Rank only candidate IDs supplied by the user. Never invent an activity or ID. Return JSON: {"candidateIds":["id", ...]}. Prefer meaningful, varied, affordable experiences that suit the stated goals and reflections. The caller rechecks all hard constraints.' },
        { role: 'user', content: JSON.stringify(context) },
      ],
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message ?? `OpenAI request failed (${response.status}).`);
  const text = payload.choices?.[0]?.message?.content;
  if (!text) throw new Error('The AI provider returned no ranking.');
  return JSON.parse(text);
}
