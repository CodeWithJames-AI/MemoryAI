import https from 'https';

export function streamGemini(task: string, apiKey: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      contents: [{ parts: [{ text: task }] }],
    });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse&key=${apiKey}`;

    const req = https.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      },
      (res) => {
        let buffer = '';
        res.on('data', (chunk: Buffer) => {
          buffer += chunk.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              const jsonStr = line.slice(6);
              if (jsonStr === '[DONE]') continue;
              try {
                const data = JSON.parse(jsonStr);
                const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
                if (text) {
                  process.stdout.write(text + '\n');
                }
              } catch {
                // ignore malformed JSON
              }
            }
          }
        });
        res.on('end', () => resolve());
        res.on('error', reject);
      }
    );

    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// CLI entrypoint
if (require.main === module) {
  const task = process.argv[2];
  const apiKey = process.env.GEMINI_API_KEY;
  if (!task) {
    console.error('Usage: node gemini-wrapper.ts <task>');
    process.exit(1);
  }
  if (!apiKey) {
    console.error('Error: GEMINI_API_KEY not set');
    process.exit(1);
  }
  streamGemini(task, apiKey).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
