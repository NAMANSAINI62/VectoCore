import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import type { Conversation } from '@/features/chatbot/chatStream';
import type { Model, Provider } from '@/features/chatbot/ModelSelector';

export const chatbotApi = createApi({
  reducerPath: 'chatbotApi',
  baseQuery: fetchBaseQuery({
    baseUrl: '/api/v1',
    credentials: 'include',
  }),
  tagTypes: ['Providers', 'Models', 'Conversations'],
  endpoints: (builder) => ({
    getProviders: builder.query<Provider[], void>({
      query: () => '/providers',
      providesTags: ['Providers'],
      keepUnusedDataFor: 300,
    }),
    getModels: builder.query<Model[], void>({
      query: () => '/models',
      providesTags: ['Models'],
      keepUnusedDataFor: 300,
    }),
    getConversations: builder.query<Conversation[], void>({
      query: () => '/conversations',
      providesTags: ['Conversations'],
      keepUnusedDataFor: 60,
    }),
  }),
});

export const {
  useGetProvidersQuery,
  useGetModelsQuery,
  useGetConversationsQuery,
} = chatbotApi;
