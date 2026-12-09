IF OBJECT_ID(N'dbo.SchemaMigrations', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SchemaMigrations (
        [Version] NVARCHAR(100) NOT NULL PRIMARY KEY,
        [AppliedAt] DATETIME2 NOT NULL CONSTRAINT DF_SchemaMigrations_AppliedAt DEFAULT SYSUTCDATETIME()
    );
END;

IF NOT EXISTS (SELECT 1 FROM dbo.SchemaMigrations WHERE [Version] = N'001_initial')
BEGIN
    CREATE TABLE dbo.RealtorRecords (
        [SortOrder] INT NOT NULL PRIMARY KEY,
        [RecordJson] NVARCHAR(MAX) NOT NULL,
        CONSTRAINT CK_RealtorRecords_RecordJson CHECK (ISJSON([RecordJson]) = 1)
    );

    CREATE TABLE dbo.AuditLogs (
        [Id] BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        [ActorName] NVARCHAR(160) NOT NULL,
        [ActorRole] NVARCHAR(40) NOT NULL,
        [ActionName] NVARCHAR(100) NOT NULL,
        [EntityType] NVARCHAR(80) NOT NULL,
        [EntityId] NVARCHAR(160) NULL,
        [DetailsJson] NVARCHAR(MAX) NULL,
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT DF_AuditLogs_CreatedAt DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_AuditLogs_CreatedAt ON dbo.AuditLogs ([CreatedAt] DESC);

    CREATE TABLE dbo.Leads (
        [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_Leads_Id DEFAULT NEWID() PRIMARY KEY,
        [ClientName] NVARCHAR(160) NOT NULL,
        [Phone] NVARCHAR(40) NOT NULL,
        [Email] NVARCHAR(200) NULL,
        [Source] NVARCHAR(80) NULL,
        [Status] NVARCHAR(30) NOT NULL CONSTRAINT DF_Leads_Status DEFAULT N'new',
        [AssignedRealtorId] NVARCHAR(100) NULL,
        [FollowUpAt] DATETIME2 NULL,
        [Notes] NVARCHAR(2000) NULL,
        [CreatedBy] NVARCHAR(160) NOT NULL,
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT DF_Leads_CreatedAt DEFAULT SYSUTCDATETIME(),
        [UpdatedAt] DATETIME2 NOT NULL CONSTRAINT DF_Leads_UpdatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT CK_Leads_Status CHECK ([Status] IN (N'new', N'contacted', N'qualified', N'converted', N'lost'))
    );
    CREATE INDEX IX_Leads_Status_FollowUpAt ON dbo.Leads ([Status], [FollowUpAt]);

    CREATE TABLE dbo.PaymentLedger (
        [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_PaymentLedger_Id DEFAULT NEWID() PRIMARY KEY,
        [RealtorId] NVARCHAR(100) NOT NULL,
        [EntryType] NVARCHAR(30) NOT NULL,
        [Amount] DECIMAL(19,2) NOT NULL,
        [Currency] CHAR(3) NOT NULL CONSTRAINT DF_PaymentLedger_Currency DEFAULT 'NGN',
        [Status] NVARCHAR(20) NOT NULL CONSTRAINT DF_PaymentLedger_Status DEFAULT N'pending',
        [Reference] NVARCHAR(120) NULL,
        [OccurredAt] DATETIME2 NULL,
        [Notes] NVARCHAR(1000) NULL,
        [CreatedBy] NVARCHAR(160) NOT NULL,
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT DF_PaymentLedger_CreatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT CK_PaymentLedger_EntryType CHECK ([EntryType] IN (N'registration', N'commission', N'refund', N'adjustment')),
        CONSTRAINT CK_PaymentLedger_Amount CHECK ([Amount] > 0),
        CONSTRAINT CK_PaymentLedger_Status CHECK ([Status] IN (N'pending', N'paid', N'void'))
    );
    CREATE INDEX IX_PaymentLedger_RealtorId_CreatedAt ON dbo.PaymentLedger ([RealtorId], [CreatedAt] DESC);

    INSERT INTO dbo.SchemaMigrations ([Version]) VALUES (N'001_initial');
END;
