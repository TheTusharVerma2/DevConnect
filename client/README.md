# DevConnect Client Web Application

DevConnect is a social platform for developers to showcase public GitHub projects, publish code updates, follow fellow engineers, and engage in community discussions.

## Key Features

- **Developer Profiles**: Customize your bio, skills tags, experience, education, and social links.
- **Automated GitHub Showcase**: Sync and display your top public GitHub repositories and star counts directly on your profile.
- **Community Feed**: Post updates with code images, like peer posts, and participate in nested comment threads.
- **Personalized & Global Feed**: Switch between the global developer feed and a personalized feed of engineers you follow.
- **Developer & Post Search**: Instant search across developer profiles, tech skills, and community discussions.
- **People You Might Build With**: Opt-in recommendations show developers with shared interests or complementary skills. Cards include the public profile, selected public projects, and an explanation based on the signals that contributed to the match.
- **Matching Controls and Feedback**: In profile settings, members can turn discovery on or off and choose whether skills, interests, and selected public GitHub repositories are used. They can mark suggestions useful, not relevant, or hide them.

Recommendations appear in the feed when the server enables `COLLABORATOR_MATCHING_ENABLED=true`. Each member must separately opt in through profile matching settings. Recommendations use only public profile skills and interests that the member allowed, plus public GitHub repositories they explicitly selected. Private repository data is not used.

AI semantic matching is optional and configured on the server. With `COLLABORATOR_AI_ENABLED=true` and a server-side `OPENAI_API_KEY`, embeddings help identify related interests, project themes, and skills. Without those settings, recommendations use rules-based matching. The client never needs the OpenAI key.

## Getting Started

First, launch the development server:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser to explore the platform.
