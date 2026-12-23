import { readTitleModel } from './title-model.js';

const SESSION_TITLE_PURPOSE = 'session-title';

export function registerSmallModelRoutes(app, { getSmallModelService }) {
  app.get('/api/small-model', async (req, res) => {
    try {
      const { describeSmallModel, listAuthenticatedProviders } = await getSmallModelService();
      const directory = typeof req.query.directory === 'string' ? req.query.directory : undefined;
      const request = {
        directory,
        preferredProviderID: typeof req.query.providerID === 'string' ? req.query.providerID : undefined,
        preferredModelID: typeof req.query.modelID === 'string' ? req.query.modelID : undefined,
      };
      const resolved = await describeSmallModel(request);
      const titleModel = resolved ? null : readTitleModel();
      const titles = titleModel
        ? await describeSmallModel({ ...request, overrideModel: `${titleModel.providerID}/${titleModel.modelID}` })
        : resolved;
      res.json({
        available: Boolean(resolved),
        titlesAvailable: Boolean(titles),
        model: resolved,
        authenticatedProviders: await listAuthenticatedProviders(directory),
      });
    } catch (error) {
      console.error('Failed to resolve small model:', error);
      res.status(500).json({ error: error.message || 'Failed to resolve small model' });
    }
  });

  app.post('/api/small-model/generate', async (req, res) => {
    try {
      const { generateSmallModelText } = await getSmallModelService();
      const { prompt, system, maxOutputTokens, model, directory, preferredProviderID, preferredModelID, purpose } = req.body || {};
      const titleModel = purpose === SESSION_TITLE_PURPOSE ? readTitleModel() : null;
      const result = await generateSmallModelText({
        prompt,
        system,
        maxOutputTokens,
        model: titleModel ? `${titleModel.providerID}/${titleModel.modelID}` : model,
        variant: titleModel?.variant,
        directory,
        preferredProviderID,
        preferredModelID,
      });
      res.json(result);
    } catch (error) {
      const statusCode = Number(error?.statusCode) || 500;
      if (statusCode >= 500) {
        console.error('Small model generation failed:', error);
      }
      res.status(statusCode).json({
        error: statusCode === 404 || error?.code === 'small-model-unavailable' || error?.code === 'generation-timeout'
          ? (error.message || 'No small model is available')
          : 'The selected Small Model could not complete this action. Choose another model in Settings → Sessions → Small Model and try again.',
        ...(error?.code ? { code: error.code } : {}),
      });
    }
  });
}
