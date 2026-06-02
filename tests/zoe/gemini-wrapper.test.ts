import https from 'https';
import { EventEmitter } from 'events';
import { streamGemini } from '../../src/zoe/gemini-wrapper';

jest.mock('https');

describe('streamGemini', () => {
  let mockRequest: EventEmitter & { write?: jest.Mock; end?: jest.Mock };
  let writeSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    writeSpy.mockRestore();
  });

  function setupMockResponse(chunks: string[]) {
    const mockResponse = new EventEmitter();
    (https.request as jest.Mock).mockImplementation((_url: string, _options: any, callback: any) => {
      callback(mockResponse);
      return mockRequest;
    });

    // Simulate receiving data chunks
    setImmediate(() => {
      for (const chunk of chunks) {
        mockResponse.emit('data', Buffer.from(chunk));
      }
      mockResponse.emit('end');
    });

    mockRequest = new EventEmitter();
    mockRequest.write = jest.fn();
    mockRequest.end = jest.fn();
    return mockRequest;
  }

  it('parses SSE JSON chunks and writes plain text line-by-line', async () => {
    const chunks = [
      'data: {"candidates": [{"content": {"parts": [{"text": "Hello"}]}}]}\n',
      'data: {"candidates": [{"content": {"parts": [{"text": " world"}]}}]}\n',
    ];
    setupMockResponse(chunks);

    await streamGemini('test task', 'fake-api-key');

    expect(writeSpy).toHaveBeenCalledWith('Hello\n');
    expect(writeSpy).toHaveBeenCalledWith(' world\n');
  });

  it('ignores malformed JSON and [DONE] markers', async () => {
    const chunks = [
      'data: [DONE]\n',
      'data: not-json\n',
      'data: {"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}\n',
    ];
    setupMockResponse(chunks);

    await streamGemini('test task', 'fake-api-key');

    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledWith('ok\n');
  });

  it('ignores chunks without text', async () => {
    const chunks = [
      'data: {"candidates": [{"content": {"parts": [{}]}}]}\n',
    ];
    setupMockResponse(chunks);

    await streamGemini('test task', 'fake-api-key');

    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('rejects on request error', async () => {
    mockRequest = new EventEmitter();
    mockRequest.write = jest.fn();
    mockRequest.end = jest.fn();

    (https.request as jest.Mock).mockImplementation((_url: string, _options: any, callback: any) => {
      callback(new EventEmitter());
      return mockRequest;
    });

    setImmediate(() => {
      mockRequest.emit('error', new Error('network failure'));
    });

    await expect(streamGemini('test task', 'fake-api-key')).rejects.toThrow('network failure');
  });
});
