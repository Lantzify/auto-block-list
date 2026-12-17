using Umbraco.Cms.Core.Composing;
using Umbraco.Cms.Core.DependencyInjection;
using Umbraco.Cms.Core.Notifications;
using Umbraco.Cms.Core.Services;
using Umbraco.Cms.Core.Sync;
using Umbraco.Cms.Web.Common.ApplicationBuilder;
using Umbraco.Cms.Infrastructure.DependencyInjection;

namespace AutoBlockList.Web.E2E
{
	/// <summary>Registers the E2E-only content and data type save handlers, the failing reads and the run-tracking middleware when E2E:Hooks is true.</summary>
	internal class E2EComposer : IComposer
	{
		public void Compose(IUmbracoBuilder builder)
		{
			if (!builder.Config.GetValue<bool>("E2E:Hooks"))
				return;

			// Stops Umbraco's server record update, 15 s after start and then every minute. A data type save that overlaps it can
			// hang for minutes on SQLite, since the save takes no lock first and its transaction can then never write.
			builder.SetServerRegistrar<SingleServerRoleAccessor>();

			builder.Services.AddHttpContextAccessor();
			builder.Services.Configure<UmbracoPipelineOptions>(options =>
				options.AddFilter(new UmbracoPipelineFilter(nameof(E2ERunTrackingMiddleware)) { PrePipeline = app => app.UseMiddleware<E2ERunTrackingMiddleware>() }));
			builder.AddNotificationHandler<ContentSavingNotification, E2EContentSavingHandler>();
			builder.AddNotificationHandler<DataTypeSavingNotification, E2EDataTypeSavingHandler>();
			builder.AddNotificationHandler<DataTypeSavedNotification, E2EDataTypeSavingHandler>();
			E2EFailingReadProxy<IMacroService>.Wrap(builder.Services);
			E2EFailingReadProxy<IDataTypeService>.Wrap(builder.Services);
		}
	}
}
