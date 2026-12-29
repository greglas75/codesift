import { createEmbeddingProvider, expectedEmbeddingModel } from "../../src/search/semantic.js";

describe("expectedEmbeddingModel — resolve model without constructing a provider", () => {
  it("names each provider's model", () => {
    expect(expectedEmbeddingModel("voyage")).toBe("voyage-code-3");
    expect(expectedEmbeddingModel("openai")).toBe("text-embedding-3-small");
    expect(expectedEmbeddingModel("ollama")).toBe("nomic-embed-text");
    expect(expectedEmbeddingModel("local")).toBe("nomic-ai/nomic-embed-text-v1.5");
  });

  it("honours an explicit local model override", () => {
    expect(expectedEmbeddingModel("local", "Xenova/all-MiniLM-L6-v2")).toBe("Xenova/all-MiniLM-L6-v2");
    expect(expectedEmbeddingModel("local", null)).toBe("nomic-ai/nomic-embed-text-v1.5");
  });

  it("detects the real-world invalidation case: openai-built index, local provider active", () => {
    // Exactly the state 266 of 336 indexes on this machine were left in.
    const storedModel = "text-embedding-3-small";
    expect(expectedEmbeddingModel("local")).not.toBe(storedModel);
  });
});

describe("Model2Vec tokenizer migration", () => {
  it.each(["minishlab/potion-base-8M", "minishlab/potion-code-16M", "org/model2vec-small"])(
    "rejects pre-WordPiece vectors for %s without invalidating other providers",
    (model) => {
      const expected = expectedEmbeddingModel("local", model);
      expect(expected).not.toBe(model);
      expect(createEmbeddingProvider("local", { localModel: model }).model).toBe(expected);
      expect(expectedEmbeddingModel("ollama", null, model)).toBe(model);
      expect(expectedEmbeddingModel("openai", null, null, model)).toBe(model);
    },
  );
});
