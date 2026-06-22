import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import path from "path";

const __dirname = path.dirname(new URL(import.meta.url).pathname);
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || "",
});

const server = new Server(
  {
    name: "gemini-veo-mcp",
    version: "1.2.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "generate_video",
        description: "Generate a video using Gemini Veo from a text prompt. This is an asynchronous operation that will poll for completion.",
        inputSchema: {
          type: "object",
          properties: {
            prompt: {
              type: "string",
              description: "The description of the video to generate",
            },
            aspect_ratio: {
              type: "string",
              enum: ["16:9", "9:16"],
              description: "The aspect ratio of the generated video (default: 16:9)",
            },
          },
          required: ["prompt"],
        },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name === "generate_video") {
    const prompt = request.params.arguments?.prompt as string;
    const aspect_ratio = (request.params.arguments?.aspect_ratio as string) || "16:9";

    try {
      console.error(`Initiating video generation for: "${prompt}"...`);
      
      // Start the generation process
      // Using the unified client with the models.generateVideos method
      let operation = await (ai as any).models.generateVideos({
        model: "veo-3.1-generate-preview",
        prompt: prompt,
        config: {
          aspectRatio: aspect_ratio,
        }
      });

      console.error("Generation started. Polling for completion...");

      // Poll for completion using the SDK's getVideosOperation
      let attempts = 0;
      const maxAttempts = 30; // 5 minutes max

      while (!operation.done && attempts < maxAttempts) {
        attempts++;
        console.error(`Waiting for video generation... (Attempt ${attempts}/${maxAttempts})`);
        await new Promise((resolve) => setTimeout(resolve, 10000));

        operation = await (ai as any).operations.getVideosOperation({ operation });
      }

      if (operation.response?.generatedVideos?.length) {
        const video = operation.response.generatedVideos[0];
        const uri = video.video?.uri;
        if (uri) {
          // Download the video
          const fs = await import("fs");
          const videoUrl = `${uri}&key=${process.env.GEMINI_API_KEY}`;
          const resp = await fetch(videoUrl);
          if (resp.ok && resp.body) {
            const { Readable } = await import("stream");
            const now = new Date();
            const dateDir = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}`;
            const outDir = path.join(__dirname, "..", "output", dateDir);
            fs.mkdirSync(outDir, { recursive: true });
            const suffix = aspect_ratio.replace(":", "x");
            const timestamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
            const filename = `veo-${suffix}-${timestamp}.mp4`;
            const outPath = path.join(outDir, filename);
            const writer = fs.createWriteStream(outPath);
            // @ts-expect-error ReadableStream → Node Readable
            Readable.fromWeb(resp.body).pipe(writer);
            await new Promise<void>((res, rej) => { writer.on("finish", res); writer.on("error", rej); });
            const sizeMB = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
            return {
              content: [
                {
                  type: "text",
                  text: `Video generated successfully!\nFile: ${outPath}\nSize: ${sizeMB} MB\nAspect ratio: ${aspect_ratio}`,
                },
              ],
            };
          }
          return {
            content: [{ type: "text", text: `Video generated!\nVideo URI: ${uri}\n(Download failed: HTTP ${resp.status})` }],
          };
        }
        return {
          isError: true,
          content: [{ type: "text", text: "Video generated but no URI found in response." }],
        };
      } else if (operation.error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Video generation failed: ${JSON.stringify(operation.error)}`,
            },
          ],
        };
      } else {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Video generation timed out after 5 minutes.",
            },
          ],
        };
      }
    } catch (error: any) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error generating video: ${error.message || JSON.stringify(error)}`,
          },
        ],
      };
    }
  }

  throw new Error("Tool not found");
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Gemini Veo MCP server running on stdio");
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
