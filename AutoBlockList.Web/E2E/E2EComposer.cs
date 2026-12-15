using Umbraco.Cms.Core.Composing;
using Umbraco.Cms.Core.DependencyInjection;
using Umbraco.Cms.Core.Notifications;
using Umbraco.Cms.Web.Common.ApplicationBuilder;

namespace AutoBlockList.Web.E2E
{
	/// <summary>Registers the E2E-only content and data type save handlers and the run-tracking middleware when E2E:Hooks is true.</summary>
	internal class E2EComposer : IComposer
	{
		public void Compose(IUmbracoBuilder builder)
		{
			if (!builder.Config.GetValue<bool>("E2E:Hooks"))
				return;

			builder.Services.AddHttpContextAccessor();
			builder.Services.Configure<UmbracoPipelineOptions>(options =>
				options.AddFilter(new UmbracoPipelineFilter(nameof(E2ERunTrackingMiddleware)) { PrePipeline = app => app.UseMiddleware<E2ERunTrackingMiddleware>() }));
			builder.AddNotificationHandler<ContentSavingNotification, E2EContentSavingHandler>();
			builder.AddNotificationHandler<DataTypeSavingNotification, E2EDataTypeSavingHandler>();
			builder.AddNotificationHandler<DataTypeSavedNotification, E2EDataTypeSavingHandler>();
		}
	}
}
