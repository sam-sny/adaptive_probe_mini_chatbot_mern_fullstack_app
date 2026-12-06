import axios from 'axios';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';
const START_INTENT_STORAGE_KEY = 'adaptive-probe:session-start-intent';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const createStartIntentKey = () => {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) {
    throw new Error('Secure session-start key generation is unavailable.');
  }

  return window.crypto.randomUUID();
};

const storeNewStartIntentKey = () => {
  if (typeof window === 'undefined') {
    throw new Error('A session can only be started in a browser.');
  }

  const key = createStartIntentKey();
  // Where: sessionStorage. What: Persist this intent key. Why: retries must reuse it.
  window.sessionStorage.setItem(START_INTENT_STORAGE_KEY, key);
  return key;
};

const getOrCreateStartIntentKey = () => {
  if (typeof window === 'undefined') {
    throw new Error('A session can only be started in a browser.');
  }

  const existingKey = window.sessionStorage.getItem(START_INTENT_STORAGE_KEY);
  if (existingKey && UUID_PATTERN.test(existingKey)) {
    // Where: pending-intent lookup. What: Reuse a valid key. Why: retries must map to the same session.
    return existingKey;
  }

  return storeNewStartIntentKey();
};

const api = axios.create({
  baseURL: `${API_URL}/api/chat`,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Attach token to outgoing requests
api.interceptors.request.use((config) => {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Error interceptor
api.interceptors.response.use(
  (response) => response,
  (error) => {
    console.error('API Error:', error.response?.data?.error || error.message);
    throw error;
  }
);

export const chatAPI = {
  getOrCreateStartIntentKey,

  // Start a distinct interview intent before navigating to the chat page.
  createNewStartIntentKey: storeNewStartIntentKey,

  // Create or retrieve the session for one interview-start intent.
  createNewSession: async (idempotencyKey) => {
    try {
      // Where: session-start POST. What: Send the intent key. Why: the server uses it to deduplicate retries.
      const response = await api.post('/session/new', {}, {
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
      });
      return response.data.data;
    } catch (error) {
      throw new Error(error.response?.data?.error || 'Failed to create session');
    }
  },

  // Submit user answer
  submitAnswer: async (sessionId, userMessage) => {
    try {
      const response = await api.post('/submit', {
        sessionId,
        userMessage,
      });
      return response.data.data;
    } catch (error) {
      throw new Error(error.response?.data?.error || 'Failed to submit answer');
    }
  },

  // Get specific session
  getSession: async (sessionId) => {
    try {
      const response = await api.get(`/session/${sessionId}`);
      return response.data.data;
    } catch (error) {
      throw new Error(error.response?.data?.error || 'Failed to fetch session');
    }
  },

  // Get all sessions
  getAllSessions: async () => {
    try {
      const response = await api.get('/sessions');
      return response.data.data;
    } catch (error) {
      throw new Error(error.response?.data?.error || 'Failed to fetch sessions');
    }
  },

  // Get session transcript
  getSessionTranscript: async (sessionId) => {
    try {
      const response = await api.get(`/session/${sessionId}/transcript`);
      return response.data.data;
    } catch (error) {
      throw new Error(error.response?.data?.error || 'Failed to fetch transcript');
    }
  },
};

export default api;
